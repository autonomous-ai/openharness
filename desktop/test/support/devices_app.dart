import 'dart:async';

import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/state/account_devices.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/viewer/device_history.dart';
import 'package:harness/viewer/device_log.dart' show DevLogHead;
import 'package:harness/ws/ws_conn.dart';

const fakeFingerprint = 'E2FB·0DF5·5FD8·E6C7';

/// A connection that answers every request with nothing: coming up, a computer has its data read.
class QuietConnection extends WsConn {
  QuietConnection()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) => Future.value({});
}

/// An app whose account device list and removal are canned, so the Devices screens' own code runs
/// unmodified with no daemon.
class FakeDevicesApp extends AppNotifier {
  FakeDevicesApp()
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        connectionForTest: (_) => QuietConnection(),
      );

  AccountDevices? devices;
  Completer<void>? loadGate;
  Object? loadError;
  String? removeError;

  /// What removing one device answers, before [removeError].
  final removeErrors = <String, String>{};

  /// Asked to be removed, and not confirmed yet.
  final removalsAsked = <String>{};
  final removed = <String>[];
  int loads = 0;
  final dismissCalls = <(String, bool)>[];

  /// What the History dialog reads; [historyMissing] is a daemon that predates it (null).
  DeviceLogHistory? history;
  bool historyMissing = false;
  int baselineSeenCalls = 0;

  @override
  Future<DeviceLogHistory?> loadDeviceHistory() async {
    if (historyMissing) return null;
    return history ?? (throw StateError('no history'));
  }

  @override
  Future<bool> dismissNewDevice(
    String pub, {
    bool liftSuspension = false,
  }) async {
    dismissCalls.add((pub, liftSuspension));
    return true;
  }

  /// What Trust again reads: each preview answer in turn, and what a confirm answers (the heads it
  /// was handed are recorded).
  final previews = <DevicesRebaseline>[];
  DevicesRebaseline? confirmAnswer;
  final confirmedHeads = <DevLogHead?>[];

  @override
  Future<DevicesRebaseline?> rebaselineDevices({
    required bool confirm,
    DevLogHead? head,
  }) async {
    if (!confirm) return previews.isEmpty ? null : previews.removeAt(0);
    confirmedHeads.add(head);
    return confirmAnswer;
  }

  @override
  Future<void> seeDeviceBaseline() async {
    baselineSeenCalls++;
  }

  /// A canned list is always there to read.
  @override
  bool get accountDevicesReadable => true;

  @override
  Future<AccountDevices?> loadDevices() async {
    loads++;
    await loadGate?.future;
    if (loadError case final error?) throw error;
    return devices;
  }

  @override
  Future<String?> removeDevice(String pub, {String machineId = ''}) async {
    removed.add(pub);
    final error = removeErrors[pub] ?? removeError;
    if (AppNotifier.removalStands(error)) {
      removalsAsked.add(pub);
      if (machineId.isNotEmpty) computersAsked[machineId] = pub;
    }
    if (error == null) {
      devices = AccountDevices(
        devices: [
          for (final d in devices?.devices ?? const <AccountDevice>[])
            if (d.pub != pub) d,
        ],
      );
    }
    devicesRevision++;
    notifyListeners();
    return error;
  }

  @override
  void removalsStillAsked(Iterable<String> pubs) => removalsAsked.addAll(pubs);

  @override
  bool removalAsked(String pub, AccountDevices? list) =>
      removalsAsked.contains(pub);
}

AccountDevice fakeDevice(
  String pub, {
  String label = 'iPad',
  String kind = 'viewer',
  bool self = false,
  DateTime? added,
  DateTime? seen,
  String fingerprint = fakeFingerprint,
  bool suspended = false,
  bool pending = false,
}) => AccountDevice(
  pub: pub,
  label: label,
  kind: kind,
  machineId: kind != 'machine'
      ? ''
      : self
      ? 'self0123456789ab'
      : 'abcdef0123456789',
  addedAt: added ?? DateTime(2026, 9, 1, 9, 30),
  fingerprint: fingerprint,
  self: self,
  lastSeen: seen,
  suspended: suspended,
  pending: pending,
);
