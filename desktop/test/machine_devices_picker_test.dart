// Machines lists the account's signed-in devices beside its machines: COMPUTERS (each machine, with
// this computer's code, and a signed-in computer that has no machine record), then PHONES & APPS.
// These moved here from Settings ▸ Your devices and Settings ▸ Profiles. The device list and every
// write are canned (support/devices_app.dart), so nothing reaches a daemon.
import 'dart:convert';

import 'package:dio/dio.dart' show CancelToken;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/e2ee/keys.dart' show fingerprint;
import 'package:harness/measurement/product_measurement.dart'
    show AddPhoneOpening;
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/widgets/app_select_field.dart';
import 'package:harness/state/account_devices.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/machine_devices.dart';
import 'package:harness/state/swarm_search.dart' show MachineSearchSection;
import 'package:harness/viewer/device_history.dart';
import 'package:harness/widgets/desktop_chrome.dart';
import 'package:harness/widgets/add_phone_dialog.dart' show AddPhoneDialog;
import 'package:harness/widgets/machine_picker_extras.dart';
import 'package:harness/widgets/machine_picker_form.dart';
import 'package:harness/widgets/device_list_review.dart'
    show showDeviceListReview;

import 'keymap_host_test.dart' show key;
import 'support/devices_app.dart';
import 'support/resource_picker.dart';
import 'support/workspace_tools.dart';
import 'swarm_screen_test.dart' show terminal;

const _localId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const _remoteId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const _strayId = 'cccccccccccccccccccccccccccccccc';

class _App extends FakeDevicesApp {
  String? daemonId;

  @override
  String? get ownDaemonMachineId => daemonId ?? super.ownDaemonMachineId;

  final dials = <String>[];

  @override
  Future<bool> connectTrusted(
    String machineId, {
    Duration timeout = const Duration(seconds: 12),
  }) async {
    dials.add(machineId);
    return false;
  }

  final deletes = <String>[];
  String? deleteError;

  /// Each Add Phone opened, by its way in.
  final addPhoneOpenings = <AddPhoneOpening>[];

  @override
  void addPhoneOpened(AddPhoneOpening from) {
    addPhoneOpenings.add(from);
    super.addPhoneOpened(from);
  }

  @override
  Future<String?> deleteMachine(String id) async {
    deletes.add(id);
    if (deleteError != null) return deleteError;
    machineStates.remove(id);
    machines = machineStates.values.map((s) => s.machine).toList();
    notifyListeners();
    return null;
  }

  void add(String id, String name, {bool local = false}) {
    final machine = Machine(
      machineId: id,
      name: name,
      authMode: MachineAuthMode.remote,
    );
    machineStates[id] = MachineState(machine)
      ..localOnly = local
      ..nodeOnline = true
      ..needsLink = false
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..connectionStatus = ConnectionStatus.connected;
    machines = machineStates.values.map((s) => s.machine).toList();
    notifyListeners();
  }
}

/// Add Phone's daemon and backend, canned so nothing reaches a network: no
/// phone waiting to pair, a sign-in code for the QR, and no pending list.
class _AddPhoneApi extends ApiClient {
  _AddPhoneApi() : super(config: AppConfig.dev, session: AuthSession());

  @override
  Future<({int status, Map<String, dynamic> body})> pair(
    String code, {
    CancelToken? cancelToken,
  }) async => (status: 409, body: <String, dynamic>{'error': 'NO_INTENT'});

  @override
  Future<({String code, Duration ttl})?> phoneSignInCode() async =>
      (code: 'h1', ttl: const Duration(seconds: 90));

  @override
  Future<Map<String, dynamic>?> daemonDevices() async => null;
}

/// The phone half of a sign-in, canned: a lamp on this network asking, and what this computer said.
class _ApproveApi extends ApiClient {
  _ApproveApi({this.sameNetwork = true, this.status = 'pending'})
    : super(config: AppConfig.dev, session: AuthSession());
  final bool sameNetwork;
  final String status;
  final looked = <String>[];
  final answers = <String>[];
  @override
  Future<Map<String, dynamic>> signInLookup(String code) async {
    looked.add(code);
    return {
      'label': 'Lamp',
      'kind': 'computer',
      'sameNetwork': sameNetwork,
      'status': status,
      'country': 'VN',
      'ipHint': '9.8.7.x',
    };
  }

  @override
  Future<void> approveSignIn(String code) async => answers.add('approve:$code');
  @override
  Future<void> denySignIn(String code) async => answers.add('deny:$code');
}

AccountDevice _device(
  String pub, {
  required String label,
  String kind = 'viewer',
  String machineId = '',
  bool self = false,
  Duration? seenAgo,
  String fingerprint = fakeFingerprint,
  bool pending = false,
}) {
  final now = DateTime.now();
  return AccountDevice(
    pub: pub,
    label: label,
    kind: kind,
    machineId: machineId,
    addedAt: now.subtract(const Duration(days: 30)),
    fingerprint: fingerprint,
    self: self,
    lastSeen: seenAgo == null ? null : now.subtract(seenAgo),
    pending: pending,
  );
}

void main() {
  late _App app;

  setUp(() {
    app = _App()
      ..add(_localId, 'Studio Mac', local: true)
      ..add(_remoteId, 'Build box');
    app.devices = AccountDevices(
      devices: [
        _device(
          'self',
          label: 'Studio Mac',
          kind: 'machine',
          machineId: _localId,
          self: true,
          fingerprint: 'D991·0A0B·0C0D·0E0F',
        ),
        _device(
          'remote',
          label: 'Build box',
          kind: 'machine',
          machineId: _remoteId,
          seenAgo: const Duration(minutes: 21),
        ),
        _device(
          'stray',
          label: 'Lab computer',
          kind: 'machine',
          machineId: _strayId,
          seenAgo: const Duration(hours: 3),
        ),
        _device(
          'phone',
          label: 'Test iPhone',
          seenAgo: const Duration(minutes: 27),
        ),
      ],
      historyAvailable: true,
    );
  });
  tearDown(() => app.dispose());

  Future<void> mount(WidgetTester tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 900);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.light),
        home: SwarmScreen(notifier: app, nativeTabs: false),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> openPicker(WidgetTester tester) async {
    await openWorkspaceManagement(tester, 'machines');
    await tester.pumpAndSettle();
    expect(resourceScope('@'), findsOneWidget);
  }

  Finder pill(String label) => find.widgetWithText(DesktopPill, label);

  testWidgets('computers, then phones and apps; this computer shows its code', (
    tester,
  ) async {
    await mount(tester);
    await openPicker(tester);
    final search = resourceSearch(tester);
    expect(search.rows.map((row) => row.title), [
      'Studio Mac',
      'Build box',
      'Lab computer',
      'Test iPhone',
      'Add machine',
    ]);
    expect(
      find.byKey(const ValueKey('machine-section:computers')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('machine-section:phones')),
      findsOneWidget,
    );
    expect(find.text('Computers'), findsOneWidget);
    expect(find.text('Phones & apps'), findsOneWidget);
    final local = search.rows.firstWhere((row) => row.title == 'Studio Mac');
    expect(local.detail, contains('This computer · code D991…'));
    final remote = search.rows.firstWhere((row) => row.title == 'Build box');
    expect(remote.detail, contains('last active 21 minutes ago'));
    // A computer signed in to the account with no machine record is still a computer.
    final stray = search.rows.firstWhere((row) => row.title == 'Lab computer');
    expect(stray.devicePub, 'stray');
    expect(stray.deviceIsComputer, isTrue);
    expect(search.machineSection(stray), MachineSearchSection.computers);

    await selectResource(tester, 'machine:$_localId');
    await tester.pumpAndSettle();
    expect(find.text('D991·0A0B·0C0D·0E0F'), findsOneWidget);
    expect(find.byKey(const ValueKey('device-code-copy:self')), findsOneWidget);
    // This computer is never removed from here.
    expect(pill('Remove'), findsNothing);
  });

  group('this computer, not on the account’s list', () {
    const holderCode = '1111·2222·3333·4444';
    final own = base64Encode(List.filled(32, 7));
    AccountDevices listed({
      required bool held,
      bool told = true,
      String? selfAt,
    }) => AccountDevices.fromDaemon({
      'self': own,
      'members': [
        if (held)
          {
            'pub': 'holder',
            'label': 'Studio Mac',
            'kind': 'machine',
            'machineId': _localId,
            'addedAt': 1,
            'fingerprint': holderCode,
            'self': false,
            'pending': true,
          },
        if (selfAt != null)
          {
            'pub': own,
            'label': 'Studio Mac',
            'kind': 'machine',
            'machineId': selfAt,
            'addedAt': 1,
            'fingerprint': fingerprint(base64Decode(own)),
            'self': true,
          },
      ],
      'pending': [if (held) 'holder'],
      if (held && told)
        'conflict': {
          'pub': 'holder',
          'label': 'Studio Mac',
          'fingerprint': holderCode,
          'addedAt': 1,
          'afterJoin': false,
        },
    })!;

    const heldLine =
        'This device’s code. Another key holds its place on your account.';
    for (final (name, list, local, daemon, line) in [
      ('another key holds its place', listed(held: true), true, null, heldLine),
      (
        'another key holds its place, not connected yet',
        listed(held: true),
        false,
        null,
        heldLine,
      ),
      (
        'another key in its place that the daemon has not told of',
        listed(held: true, told: false),
        false,
        _localId,
        'This device’s code. It isn’t on your account’s list.',
      ),
      ('no list yet', listed(held: false), true, null, 'This device’s code.'),
      (
        'its key listed under the id it had before, another in its place',
        listed(held: true, told: false, selfAt: _strayId),
        true,
        null,
        'This device’s code. Your other devices show the same code for it.',
      ),
    ]) {
      testWidgets('$name: its row and page show its own code', (tester) async {
        app.devices = list;
        app.daemonId = daemon;
        app.stateOf(_localId)!.localOnly = local;
        final code = fingerprint(base64Decode(own));
        await mount(tester);
        await openPicker(tester);
        final row = resourceSearch(tester).rows
            .singleWhere((row) => row.title == 'Studio Mac');
        expect(
          row.detail,
          contains('This computer · code ${code.split('·').first}…'),
        );
        expect(row.detail, isNot(contains('New')));
        await selectResource(tester, 'machine:$_localId');
        await tester.pumpAndSettle();
        expect(find.text(code), findsOneWidget);
        expect(find.text(holderCode), findsNothing);
        expect(find.text(line), findsOneWidget);
        // Nothing here vouches for the key that holds its place, or removes this computer.
        expect(pill('It’s mine'), findsNothing);
        expect(pill('Remove'), findsNothing);
      });
    }

    testWidgets('the record it had before offers no Remove', (tester) async {
      app.add(_strayId, 'Old record');
      app.devices = listed(held: false, selfAt: _strayId);
      app.daemonId = _localId;
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, 'machine:$_strayId');
      await tester.pumpAndSettle();
      expect(pill('Remove'), findsNothing);
    });

    testWidgets('another computer keeps its own code', (tester) async {
      app.devices = AccountDevices(
        devices: [
          _device(
            'remote',
            label: 'Build box',
            kind: 'machine',
            machineId: _remoteId,
            fingerprint: holderCode,
          ),
        ],
        ownCode: fingerprint(base64Decode(own)),
      );
      // The account's list gives it this computer's id by mistake; the daemon's own word counts.
      app.daemonId = _localId;
      app.stateOf(_remoteId)!.localOnly = true;
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, 'machine:$_remoteId');
      await tester.pumpAndSettle();
      expect(find.text(holderCode), findsOneWidget);
      expect(find.text(fingerprint(base64Decode(own))), findsNothing);
    });
  });

  group('a computer set up again', () {
    const line = 'Build box needs a new sign-in';

    /// The account's list as this computer's daemon sends it, [waits] null from one that predates it.
    AccountDevices listed({
      required bool? waits,
      bool pending = true,
      bool suspended = false,
      bool otherKey = false,
      String? heldBy,
      String machineId = _remoteId,
      String label = 'Build box',
    }) => AccountDevices.fromDaemon({
      'self': 'self',
      'members': [
        {
          'pub': 'again',
          'label': label,
          'kind': 'machine',
          'machineId': machineId,
          'addedAt': 1,
          'fingerprint': fakeFingerprint,
          'self': false,
          'pending': pending,
          'suspended': suspended,
          'waits': ?waits,
          if (otherKey) 'otherKey': true,
          'heldBy': ?heldBy,
        },
      ],
      'pending': [if (pending) 'again'],
    })!;

    Future<void> open(WidgetTester tester, {String? row}) async {
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, row ?? 'machine:$_remoteId');
      await tester.pumpAndSettle();
    }

    String detail(WidgetTester tester) =>
        resourceSearch(tester).rows
            .singleWhere((row) => row.title == 'Build box')
            .detail;

    for (final (name, machineId, row) in [
      ('', _remoteId, 'machine:$_remoteId'),
      (', with no machine record', _strayId, 'device:again'),
    ]) {
      testWidgets(
        'held back$name: New, says why, no It’s mine; once in, It’s mine is there',
        (tester) async {
          if (machineId == _strayId) app.machineStates.remove(_remoteId);
          app.devices = listed(
            waits: true,
            machineId: machineId,
            heldBy: 'Phone',
          );
          await open(tester, row: row);
          expect(detail(tester), contains('New'));
          expect(find.text(line), findsOneWidget);
          expect(
            find.text(
              'Its access was removed by Phone, a device you haven’t confirmed. '
              'Check your devices, then remove Build box and sign in on it again.',
            ),
            findsOneWidget,
          );
          expect(pill('It’s mine'), findsNothing);
          expect(pill('Remove'), findsOneWidget);

          app.devices = listed(waits: false, machineId: machineId);
          app.devicesRevision++;
          app.notifyListeners();
          await tester.pumpAndSettle();
          expect(detail(tester), contains('New'));
          expect(find.text(line), findsNothing);
          await tester.tap(pill('It’s mine'));
          await tester.pumpAndSettle();
          expect(app.dismissCalls, [('again', false)]);
          expect(detail(tester), isNot(contains('New')));
        },
      );
    }

    testWidgets('one with no name is not called this computer', (tester) async {
      app.devices = listed(waits: true, label: ' ', machineId: _strayId);
      await open(tester, row: 'device:again');
      expect(
        find.textContaining('Unnamed device needs a new sign-in'),
        findsOneWidget,
      );
    });

    testWidgets('linked with another key: New, says so, no It’s mine', (
      tester,
    ) async {
      app.devices = listed(waits: true, otherKey: true);
      await open(tester);
      expect(detail(tester), contains('New'));
      expect(find.text(line), findsOneWidget);
      expect(
        find.text(
          'Another key holds Build box’s place on your account. '
          'Check your devices, then remove Build box and sign in on it again.',
        ),
        findsOneWidget,
      );
      expect(pill('It’s mine'), findsNothing);
      expect(pill('Remove'), findsOneWidget);
    });

    for (final (state, change) in <(String, void Function(MachineState))>[
      ('Tim can open it', (_) {}),
      (
        'not dialled',
        (m) => m.connectionStatus = ConnectionStatus.disconnected,
      ),
      ('off', (m) => m.nodeOnline = false),
      ('Tim knows no reason', (m) => m.needsLink = true),
      (
        'another reason',
        (m) => m
          ..needsLink = true
          ..linkAsk = LinkAsk.refused,
      ),
    ]) {
      for (final waits in [true, null]) {
        testWidgets(
          'another key in its place, $state${waits == null ? ', with no word on waiting' : ''}: its page says so',
          (tester) async {
            app.devices = listed(
              waits: waits,
              otherKey: true,
              label: 'build-box.local',
            );
            change(app.stateOf(_remoteId)!);
            await open(tester);
            expect(find.text(line), findsOneWidget);
            expect(
              find.textContaining(
                'Another key holds Build box’s place on your account.',
              ),
              findsOneWidget,
            );
            expect(find.textContaining('build-box.local'), findsNothing);
            expect(pill('It’s mine'), findsNothing);
          },
        );
      }
    }

    testWidgets('off as well: its row and its page say both, in one order', (
      tester,
    ) async {
      app.devices = listed(waits: true);
      final machine = app.stateOf(_remoteId)!..nodeOnline = false;
      await open(tester);
      for (final asks in [false, true]) {
        machine.needsLink = asks;
        app.notifyListeners();
        await tester.pumpAndSettle();
        expect(
          detail(tester),
          startsWith(
            'Machine · Not connected · Offline · New · 0 harnesses · added ',
          ),
        );
        expect(find.text(line), findsOneWidget);
        expect(find.text('Offline · New'), findsOneWidget);
      }
      // Not held back, and no reason known.
      app.devices = listed(waits: false, pending: false);
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(detail(tester), contains(' · Not connected · Offline · '));
      expect(find.text('Not connected · Offline'), findsOneWidget);
    });

    testWidgets('New is right after the state, in its row and on its page', (
      tester,
    ) async {
      app.devices = listed(waits: false);
      await open(tester);
      expect(
        detail(tester),
        startsWith('Machine · New · 0 harnesses · added '),
      );
      expect(find.text('Connected · New'), findsOneWidget);
      // With no machine record.
      app.devices = listed(waits: false, machineId: _strayId);
      app.machineStates.remove(_remoteId);
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(detail(tester), startsWith('Computer · New · added '));
    });

    testWidgets('an older daemon says it by its link alone: the same page', (
      tester,
    ) async {
      app.devices = listed(waits: null, pending: false);
      app.stateOf(_remoteId)!
        ..needsLink = true
        ..linkAsk = LinkAsk.setUpAgain;
      await open(tester);
      expect(detail(tester), contains('New'));
      expect(find.text(line), findsOneWidget);
      expect(pill('It’s mine'), findsNothing);
    });

    testWidgets('an older daemon that says nothing of it: as before', (
      tester,
    ) async {
      app.devices = listed(waits: null);
      await open(tester);
      expect(find.text(line), findsNothing);
      expect(pill('It’s mine'), findsOneWidget);
    });

    testWidgets('suspended as well: It’s mine lifts that, then it waits', (
      tester,
    ) async {
      app.devices = listed(waits: false, suspended: true);
      app.stateOf(_remoteId)!
        ..needsLink = true
        ..linkAsk = LinkAsk.setUpAgain;
      await open(tester);
      expect(detail(tester), contains('Suspended'));
      await tester.tap(pill('It’s mine'));
      expect(app.dismissCalls, [('again', true)]);
      app.devices = listed(waits: true);
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(detail(tester), contains('New'));
      expect(pill('It’s mine'), findsNothing);
    });
  });

  testWidgets('a phone: its facts and code; Remove signs it out after asking', (
    tester,
  ) async {
    await mount(tester);
    await openPicker(tester);
    await selectResource(tester, 'device:phone');
    await tester.pumpAndSettle();
    expect(find.text('App'), findsOneWidget);
    expect(find.text(fakeFingerprint), findsOneWidget);
    await tester.tap(pill('Remove'));
    await tester.pumpAndSettle();
    expect(find.text('Remove Test iPhone?'), findsOneWidget);
    expect(app.removed, isEmpty);
    await tester.tap(find.byKey(const Key('account-device-confirm')));
    await tester.pumpAndSettle();
    expect(app.removed, ['phone']);
    expect(
      resourceSearch(tester).rows.any((row) => row.devicePub == 'phone'),
      isFalse,
    );
  });

  testWidgets(
    'a computer that says why it asks for its link: so does its page, off too',
    (tester) async {
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, 'machine:$_remoteId');
      await tester.pumpAndSettle();
      const line = 'Build box was removed from your account.';
      expect(find.text(line), findsNothing);
      final machine = app.stateOf(_remoteId)!
        ..needsLink = true
        ..linkAsk = LinkAsk.removed;
      app.devices = const AccountDevices(devices: []);
      app.devicesRevision++;
      for (final online in [true, false]) {
        machine.nodeOnline = online;
        app.notifyListeners();
        await tester.pumpAndSettle();
        // Once, under its state.
        expect(find.textContaining(line), findsOneWidget);
        expect(
          find.text(
            '$line Remove it here, then sign in to Harness on it again.',
          ),
          findsOneWidget,
        );
        expect(
          find.text(online ? 'Removed' : 'Removed · Offline'),
          findsOneWidget,
        );
        expect(pill('Remove'), findsOneWidget);
        expect(pill('Try again'), findsNothing);
      }
    },
  );

  testWidgets(
    'a removed computer can only be removed, by mouse and by keyboard',
    (tester) async {
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, 'machine:$_remoteId');
      await tester.pumpAndSettle();
      Finder actions() => find.descendant(
        of: find.byKey(const ValueKey('swarm-search-resource-actions')),
        matching: find.byType(DesktopPill),
      );
      List<String> labels() => [
        for (final button in tester.widgetList<DesktopPill>(actions()))
          button.label,
      ];
      Future<List<String>> commands(String query) async {
        await key(tester, LogicalKeyboardKey.keyP, cmd: true, shift: true);
        await tester.enterText(
          find.byKey(const ValueKey('resource-command-input')),
          query,
        );
        await tester.pump();
        final titles = [
          for (final row in resourceSearch(tester).rows) row.title,
        ];
        await key(tester, LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();
        return titles;
      }

      expect(labels(), containsAll(['Rename', 'Share', 'Remove']));
      expect(await commands('Rename'), contains('Rename “Build box”'));
      await key(tester, LogicalKeyboardKey.keyR, ctrl: true, shift: true);
      await tester.pumpAndSettle();
      expect(find.byType(MachinePickerForm), findsOneWidget);
      await key(tester, LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byType(MachinePickerForm), findsNothing);

      app.stateOf(_remoteId)!
        ..needsLink = true
        ..linkAsk = LinkAsk.removed;
      app.devices = const AccountDevices(devices: []);
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(labels(), ['Remove']);
      expect(await commands('Rename'), isNot(contains('Rename “Build box”')));
      expect(await commands('Share'), isNot(contains('Share')));
      expect(await commands('Remove'), contains('Remove “Build box”'));
      await key(tester, LogicalKeyboardKey.keyR, ctrl: true, shift: true);
      await tester.pumpAndSettle();
      expect(find.byType(MachinePickerForm), findsNothing);
      // Return goes to its one button, and there it asks first.
      await key(tester, LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(find.text('Remove Build box?'), findsNothing);
      expect(tester.widget<DesktopPill>(actions()).focusNode!.hasFocus, isTrue);
      await key(tester, LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(find.text('Remove Build box?'), findsOneWidget);
      expect(app.removed, isEmpty);
      // Nor does Tab find another.
      await key(tester, LogicalKeyboardKey.escape);
      await key(tester, LogicalKeyboardKey.tab);
      await tester.pumpAndSettle();
      expect(labels(), ['Remove']);
      expect(find.byType(MachinePickerForm), findsNothing);
    },
  );

  testWidgets(
    'its record stays after our own Remove: the removed one at once, said once',
    (tester) async {
      app
        ..deleteError = 'Harness answered 500. Try again shortly.'
        ..devices = AccountDevices.fromDaemon({
          'members': [
            {
              'pub': 'remote',
              'label': 'Build box',
              'kind': 'machine',
              'machineId': _remoteId,
              'addedAt': 1,
              'fingerprint': fakeFingerprint,
              'self': false,
              'waits': true,
            },
          ],
          'pending': <String>[],
        });
      app.stateOf(_remoteId)!
        ..needsLink = true
        ..linkAsk = LinkAsk.setUpAgain;
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, 'machine:$_remoteId');
      await tester.pumpAndSettle();
      expect(find.text('Build box needs a new sign-in'), findsOneWidget);
      for (var press = 0; press < 2; press++) {
        await tester.tap(pill('Remove'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const ValueKey('machine-form:Remove')));
        await tester.pumpAndSettle();
        expect(
          find.text('Couldn’t remove Build box. Try again.'),
          findsOneWidget,
        );
        expect(find.textContaining('500'), findsNothing);
        expect(find.textContaining('haven’t confirmed'), findsNothing);
        expect(find.text('Removed'), findsOneWidget);
        expect(
          find.text(
            'Build box was removed from your account. Remove it here, then sign in to Harness on it again.',
          ),
          findsOneWidget,
        );
        expect(app.deletes, hasLength(press + 1));
      }
      // What was still on its way says what it did before.
      app.localFailureForTest(_remoteId, 4404, 'MACHINE_SET_UP_AGAIN');
      await tester.pumpAndSettle();
      expect(find.text('Removed'), findsOneWidget);
      // Its timers end within the test.
      await tester.pumpWidget(const SizedBox());
      app.dispose();
      app = _App();
    },
  );

  testWidgets(
    'a computer shared with this account that can’t be opened: only that, and nothing to do',
    (tester) async {
      const shared = Machine(
        machineId: _remoteId,
        name: 'Build box',
        authMode: MachineAuthMode.remote,
        machineShare: MachineShare(
          ownerName: 'Ann',
          ownerEmail: 'ann@example.test',
          via: 'email',
          added: true,
        ),
      );
      app.machineStates[_remoteId] = MachineState(shared)
        ..nodeOnline = true
        ..needsLink = true;
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, 'machine:$_remoteId');
      await tester.pumpAndSettle();
      expect(find.text('Can’t reach Build box yet.'), findsOneWidget);
      expect(find.textContaining('signed in to your account'), findsNothing);
      expect(pill('Try again'), findsNothing);
      expect(pill('Remove'), findsNothing);
    },
  );

  testWidgets(
    'no room for a computer: its page says so, beside the list, with nothing to try',
    (tester) async {
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, 'machine:$_remoteId');
      app.stateOf(_remoteId)!
        ..needsLink = true
        ..linkAsk = LinkAsk.tooMany;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(
        find.text(
          'Your account has too many devices. Remove ones you no longer use.',
        ),
        findsOneWidget,
      );
      expect(pill('Try again'), findsNothing);
      expect(resourceScope('@'), findsOneWidget);
    },
  );

  testWidgets(
    'a computer that refuses this one: its page says where to look, and tries again',
    (tester) async {
      await mount(tester);
      await openPicker(tester);
      app.stateOf(_remoteId)!
        ..needsLink = true
        ..linkAsk = LinkAsk.refused;
      app.notifyListeners();
      await selectResource(tester, 'machine:$_remoteId');
      await tester.pumpAndSettle();
      for (final line in [
        'Build box doesn’t let this computer in. Look on Build box: it says what to do.',
        'In Tim on Build box: Machines, ${app.stateOf(_localId)!.machine.displayName}. Without Tim, run there: harness devices list',
        'Nothing there? Try again in a minute.',
      ]) {
        expect(find.text(line), findsOneWidget, reason: line);
      }
      await tester.tap(pill('Try again'));
      await tester.pumpAndSettle();
      expect(app.dials, [_remoteId]);
      // Said to be off too: what refused it may have been mended since.
      for (final ask in [LinkAsk.refused, LinkAsk.otherCode]) {
        app.stateOf(_remoteId)!
          ..nodeOnline = false
          ..linkAsk = ask;
        app.notifyListeners();
        await tester.pumpAndSettle();
        expect(pill('Try again'), findsOneWidget, reason: '$ask');
      }
      // Only off: there is nothing to try.
      app.stateOf(_remoteId)!.linkAsk = null;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(pill('Try again'), findsNothing);
      expect(find.textContaining('Can’t reach'), findsNothing);
    },
  );

  testWidgets(
    'Remove on a computer signs it out AND deletes its machine record, and says so first',
    (tester) async {
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, 'machine:$_remoteId');
      await tester.pumpAndSettle();
      expect(pill('Delete'), findsNothing);
      await tester.tap(pill('Remove'));
      await tester.pumpAndSettle();
      expect(find.text('Remove Build box?'), findsOneWidget);
      expect(
        find.text(
          'It leaves your tabs and shares. To use it again, sign in to Harness on '
          'Build box itself. When it’s back, compare its code.',
        ),
        findsOneWidget,
      );
      expect(app.removed, isEmpty);
      expect(app.deletes, isEmpty);
      await tester.tap(find.byKey(const ValueKey('machine-form:Remove')));
      await tester.pumpAndSettle();
      expect(app.removed, ['remote']);
      expect(app.deletes, [_remoteId]);
    },
  );

  testWidgets(
    'Add machine says what to do in its one line; the preview keeps the steps',
    (tester) async {
      const line = 'Install Tim there and sign in to the same account';
      await mount(tester);
      await openPicker(tester);
      final add = resourceSearch(tester).rows
          .singleWhere((row) => row.isCreate);
      expect(add.title, 'Add machine');
      // Not "On the other computer:", the first line of the steps, cut off there.
      expect(add.detail, line);
      expect(add.terminalDetail, line);
      expect(
        find.descendant(
          of: find.byKey(ValueKey(add.id)),
          matching: find.text(line, findRichText: true),
        ),
        findsWidgets,
      );
      await selectResource(tester, add.id);
      await tester.pumpAndSettle();
      for (final step in [
        'On the other computer:',
        '1. Install the app or CLI.',
        '2. Sign in to the same account.',
        'It appears here and connects on its own.',
      ]) {
        expect(find.text(step), findsOneWidget, reason: step);
      }
    },
  );

  testWidgets('a sign-out that fails leaves the machine record alone', (
    tester,
  ) async {
    app.removeError = 'OFFLINE';
    await mount(tester);
    await openPicker(tester);
    await selectResource(tester, 'machine:$_remoteId');
    await tester.pumpAndSettle();
    await tester.tap(pill('Remove'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('machine-form:Remove')));
    await tester.pumpAndSettle();
    expect(app.removed, ['remote']);
    expect(app.deletes, isEmpty);
    expect(
      find.textContaining('Couldn’t remove Build box. Try again.'),
      findsOneWidget,
    );
  });

  testWidgets(
    'a computer’s removal not confirmed yet: said on the page and its row, its record kept',
    (tester) async {
      app.removeError = 'UNCONFIRMED';
      await mount(tester);
      await openPicker(tester);
      await selectResource(tester, 'machine:$_remoteId');
      await tester.pumpAndSettle();
      await tester.tap(pill('Remove'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('machine-form:Remove')));
      await tester.pumpAndSettle();
      expect(app.removed, ['remote']);
      expect(app.deletes, isEmpty);
      expect(
        find.text('Asked to remove Build box. Not confirmed yet.'),
        findsWidgets,
      );
      expect(
        resourceSearch(tester).rows
            .firstWhere((row) => row.id == 'machine:$_remoteId')
            .detail,
        endsWith('Removal not confirmed yet'),
      );
      expect(pill('Remove'), findsOneWidget);

      // Off a list that is no proof: a second Remove still leaves its record.
      app.devices = AccountDevices(
        devices: [
          for (final d in app.devices!.devices)
            if (d.pub != 'remote') d,
        ],
        frozenReason: 'fork',
      );
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(
        resourceSearch(tester).rows
            .firstWhere((row) => row.id == 'machine:$_remoteId')
            .detail,
        endsWith('Removal not confirmed yet'),
      );
      await tester.tap(pill('Remove'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('machine-form:Remove')));
      await tester.pumpAndSettle();
      expect(app.deletes, isEmpty);
      expect(
        find.text('Asked to remove Build box. Not confirmed yet.'),
        findsWidgets,
      );

      // Proved: the next one deletes it.
      app.devices = AccountDevices(devices: app.devices!.devices);
      app.removalsAsked.clear();
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pumpAndSettle();
      await tester.tap(pill('Remove'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('machine-form:Remove')));
      await tester.pumpAndSettle();
      expect(app.deletes, [_remoteId]);
    },
  );

  testWidgets('History… opens the account’s device history', (tester) async {
    app.history = const DeviceLogHistory(rows: [], complete: true);
    await mount(tester);
    await openPicker(tester);
    await tester.tap(find.byKey(const Key('account-devices-history')));
    await tester.pumpAndSettle();
    expect(find.text('Device history'), findsOneWidget);
  });

  // A device with no screen (a lamp, #1410) says eight digits aloud; this computer approves it as a
  // phone would, with the same "Sign in …?" before anything is sent.
  testWidgets(
    'Approve a device takes the code a device says, and asks before approving',
    (tester) async {
      final api = _ApproveApi();
      app.api = api;
      await mount(tester);
      await openPicker(tester);
      await tester.tap(find.byKey(const Key('machine-picker-approve-device')));
      await tester.pumpAndSettle();
      final next = find.byKey(const Key('sign-in-code-continue'));
      await tester.enterText(
        find.byKey(const Key('sign-in-code-field')),
        '1234 567',
      );
      await tester.pump();
      expect(tester.widget<FilledButton>(next).onPressed, isNull);
      await tester.enterText(
        find.byKey(const Key('sign-in-code-field')),
        '1234 5678',
      );
      await tester.pump();
      await tester.tap(next);
      await tester.pumpAndSettle();
      expect(api.looked, ['12345678']);
      expect(find.text('Sign in Lamp?'), findsOneWidget);
      expect(api.answers, isEmpty);
      await tester.tap(find.byKey(const Key('approve-sign-in-approve')));
      await tester.pumpAndSettle();
      expect(api.answers, ['approve:12345678']);
    },
  );

  Future<void> typeCode(WidgetTester tester, String code) async {
    await tester.tap(find.byKey(const Key('machine-picker-approve-device')));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('Never type a code someone sent you'),
      findsOneWidget,
    );
    await tester.enterText(find.byKey(const Key('sign-in-code-field')), code);
    await tester.pump();
    await tester.tap(find.byKey(const Key('sign-in-code-continue')));
    await tester.pumpAndSettle();
  }

  // A code is easily read out over a call or a chat: a device on another network takes a deliberate
  // hold, as on the phone, never one click.
  testWidgets('a device on another network is approved only by holding', (
    tester,
  ) async {
    final api = _ApproveApi(sameNetwork: false);
    app.api = api;
    await mount(tester);
    await openPicker(tester);
    await typeCode(tester, '12345678');
    expect(
      find.textContaining('On another network (VN · 9.8.7.x)'),
      findsOneWidget,
    );
    final hold = find.byKey(const Key('approve-sign-in-approve'));
    await tester.tap(hold);
    await tester.pump(const Duration(milliseconds: 300));
    expect(api.answers, isEmpty, reason: 'a click is not a hold');
    final gesture = await tester.startGesture(tester.getCenter(hold));
    await tester
        .pump(); // the hold's clock starts on the first frame after the press
    await tester.pump(const Duration(milliseconds: 2100));
    await gesture.up();
    await tester.pumpAndSettle();
    expect(api.answers, ['approve:12345678']);
  });

  testWidgets('a code someone else answered warns before the device asks', (
    tester,
  ) async {
    final api = _ApproveApi(status: 'approved');
    app.api = api;
    await mount(tester);
    await openPicker(tester);
    await typeCode(tester, '12345678');
    expect(
      find.textContaining('Someone else already answered this code'),
      findsOneWidget,
    );
    expect(api.answers, isEmpty);
  });

  testWidgets('Show in this window narrows the window to one computer', (
    tester,
  ) async {
    await mount(tester);
    await openPicker(tester);
    final field = find.byKey(const Key('machine-window-choice-field'));
    expect(field, findsOneWidget);
    final select = tester.widget<AppSelectField<String?>>(field);
    expect(select.value, isNull);
    expect(select.options.map((o) => o.label), [
      'All machines',
      'Studio Mac',
      'Build box',
    ]);
    select.onChanged(_remoteId);
    await tester.pumpAndSettle();
    expect(app.machineProfileId, _remoteId);
    tester.widget<AppSelectField<String?>>(field).onChanged(null);
    await tester.pumpAndSettle();
    expect(app.machineProfileId, isNull);
  });

  testWidgets(
    'a computer that is not connected or is offline cannot be chosen; one chosen stays',
    (tester) async {
      app.machineStates[_remoteId]!.connectionStatus =
          ConnectionStatus.disconnected;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ListenableBuilder(
              listenable: app,
              builder: (context, _) => MachineWindowChoice(app: app),
            ),
          ),
        ),
      );
      List<String> offered() => tester
          .widget<AppSelectField<String?>>(
            find.byKey(const Key('machine-window-choice-field')),
          )
          .options
          .map((o) => o.label)
          .toList();
      expect(offered(), ['All machines', 'Studio Mac']);
      app.machineStates[_remoteId]!
        ..connectionStatus = ConnectionStatus.connected
        ..nodeOnline = false;
      app.notifyListeners();
      await tester.pump();
      expect(offered(), ['All machines', 'Studio Mac']);
      app.machineStates[_remoteId]!.nodeOnline = true;
      app.notifyListeners();
      await tester.pump();
      expect(offered(), ['All machines', 'Studio Mac', 'Build box']);
      app.setMachineProfile(_remoteId);
      app.machineStates[_remoteId]!.nodeOnline = false;
      app.notifyListeners();
      await tester.pump();
      final field = tester.widget<AppSelectField<String?>>(
        find.byKey(const Key('machine-window-choice-field')),
      );
      expect(field.value, _remoteId);
      expect(
        field.options.firstWhere((o) => o.value == _remoteId).note,
        contains('Offline'),
      );
      app.machineStates[_remoteId]!.needsLink = true;
      app.notifyListeners();
      await tester.pump();
      expect(
        tester
            .widget<AppSelectField<String?>>(
              find.byKey(const Key('machine-window-choice-field')),
            )
            .options
            .firstWhere((o) => o.value == _remoteId)
            .note,
        contains('Not connected · Offline'),
      );
    },
  );

  testWidgets('apps unused for 90 days are offered for removal together', (
    tester,
  ) async {
    app.devices = AccountDevices(
      devices: [
        ...app.devices!.devices,
        _device(
          'old',
          label: 'Old browser',
          seenAgo: const Duration(days: 120),
        ),
      ],
    );
    await mount(tester);
    await openPicker(tester);
    expect(find.byKey(const Key('account-devices-unused')), findsOneWidget);
    await tester.tap(find.byKey(const Key('account-devices-remove-unused')));
    await tester.pumpAndSettle();
    expect(find.text('Remove 1 unused app?'), findsOneWidget);
    await tester.tap(find.byKey(const Key('account-device-confirm')));
    await tester.pumpAndSettle();
    expect(app.removed, ['old']);
  });

  testWidgets('the devices already on the account are said once; Got it', (
    tester,
  ) async {
    app.devices = AccountDevices(
      devices: app.devices!.devices,
      baselineSeen: false,
      baselineKeys: const ['phone'],
    );
    await mount(tester);
    await openPicker(tester);
    expect(find.byKey(const Key('account-devices-baseline')), findsOneWidget);
    await tester.tap(find.byKey(const Key('account-devices-baseline-gotit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('account-devices-baseline')), findsNothing);
    expect(app.baselineSeenCalls, 1);
  });

  testWidgets(
    'a frozen list offers Review…, which trusts it again after asking',
    (tester) async {
      app.devices = AccountDevices(
        devices: app.devices!.devices,
        frozenReason: 'fork',
      );
      app.previews.add(
        const DevicesRebaseline(added: ['Test iPhone'], removed: []),
      );
      app.confirmAnswer = const DevicesRebaseline(added: [], removed: []);
      await mount(tester);
      await openPicker(tester);
      expect(find.byKey(const Key('account-devices-frozen')), findsOneWidget);
      await tester.tap(find.byKey(const Key('account-devices-review')));
      await tester.pumpAndSettle();
      expect(find.text('Trust this device list again?'), findsOneWidget);
      await tester.tap(find.byKey(const Key('account-device-confirm')));
      await tester.pumpAndSettle();
      expect(app.confirmedHeads, hasLength(1));
    },
  );

  testWidgets('the review line opens Machines over any dialog', (tester) async {
    await mount(tester);
    final context = tester.element(find.byType(SwarmScreen));
    showDeviceListReview(context, app);
    await tester.pumpAndSettle();
    expect(resourceScope('@'), findsOneWidget);
    expect(app.machinesRequest, isNull);
  });

  testWidgets('Add Phone’s way in selects the first phone', (tester) async {
    await mount(tester);
    app.requestMachines(phones: true);
    await tester.pumpAndSettle();
    expect(resourceSearch(tester).selected?.devicePub, 'phone');
  });

  testWidgets('See your phones, once Add Phone has its phone, opens Machines '
      'at its phones', (tester) async {
    app
      ..api = _AddPhoneApi()
      ..signedIn = true
      ..currentUser = const CurrentUserProfile(email: 'dee@example.test');
    // A terminal open, as on a desk in use: closing the dialog hands focus
    // back to it, and only then did the link fail.
    app.add('m', 'Test host');
    app.machineStates['m']!.agents = [
      const Agent(
        id: 'a0',
        name: 'Agent 0',
        engine: 'codex',
        terminalAvailable: true,
      ),
    ];
    app.adoptSessionForTest(terminal('a0', []));
    await mount(tester);
    expect(app.panes, isNotEmpty);
    // In by Machines' own Add phone: the account has a phone already, so the
    // tab row has no Add Phone of its own.
    await openPicker(tester);
    await tester.tap(find.byKey(const Key('machine-picker-add-phone')));
    await tester.pumpAndSettle();
    expect(find.byType(AddPhoneDialog), findsOneWidget);
    expect(app.addPhoneOpenings, [AddPhoneOpening.machines]);
    expect(resourceScope('@'), findsNothing);

    app.ownDaemonMachineIdForTest(_localId);
    await tester.runAsync(
      () => app.handleEventForTest(_localId, {
        'type': 'device_key_added',
        'payload': {
          'pub': 'new-phone',
          'label': 'Phat’s S23',
          'kind': 'viewer',
        },
      }),
    );
    await tester.pump();
    expect(find.text('Phat’s S23 is ready.'), findsOneWidget);

    // Right after the dialog's pop the workspace's route is not current yet:
    // opening Machines then was refused, and the link did nothing.
    await tester.tap(find.byKey(const ValueKey('add-phone-see-phones')));
    await tester.pumpAndSettle();
    expect(find.byType(AddPhoneDialog), findsNothing);
    expect(resourceScope('@'), findsOneWidget);
    expect(
      resourceSearch(tester).selected?.devicePub,
      isIn(['phone', 'new-phone']),
    );
  });

  test('without a device list there are only machines', () async {
    app.loadError = StateError('daemon predates the list');
    final devices = MachineDevices(app)..start();
    await Future<void>.delayed(Duration.zero);
    expect(devices.loaded, isTrue);
    expect(devices.devices, isNull);
    expect(devices.rows({_localId}), isEmpty);
    devices.dispose();
  });
}
