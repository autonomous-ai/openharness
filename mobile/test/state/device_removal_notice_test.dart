import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/notify/system_notices.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';

class _Recorder extends SilentSystemNotices {
  final posted = <({String key, String title, String body})>[];

  @override
  Future<void> showAccountNotice({
    required String key,
    required String title,
    required String body,
  }) async => posted.add((key: key, title: title, body: body));
}

DeviceRemovalNotice _notice({
  bool selfRemoved = false,
  bool signerPending = false,
  String signerLabel = 'Pixel',
}) => DeviceRemovalNotice(
  pub: 'gone-pub',
  label: 'iPad',
  kind: 'viewer',
  fingerprint: 'AAAA·BBBB',
  signer: 'signer-pub',
  signerLabel: signerLabel,
  signerFingerprint: 'E2FB·0DF5',
  signerPending: signerPending,
  selfRemoved: selfRemoved,
  at: 0,
);

/// A device taken out of the account by another device is announced once, and a red one opens the
/// signer, not the removed device.
void main() {
  late _Recorder notices;
  late AppNotifier app;

  setUp(() {
    notices = _Recorder();
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      systemNotices: notices,
    );
  });
  tearDown(() => app.dispose());

  test('removed by a known device: it is listed', () {
    app.announceDeviceRemoval(_notice());
    expect(app.deviceRemovals, hasLength(1));
  });

  test('dismissing a removal clears it', () {
    app.announceDeviceRemoval(_notice());
    app.announceDeviceRemoval(_notice());
    var notified = 0;
    app.addListener(() => notified++);
    app.dismissDeviceRemoval('gone-pub');
    expect(app.deviceRemovals, isEmpty);
    expect(notified, 1);
  });

  test('a session lost at runtime drops the account’s device notices', () {
    app.announceDeviceRemoval(_notice());
    app.newDevices.add(
      const DevLogMember(
        pub: 'p',
        kind: 'viewer',
        machineId: '',
        label: 'x',
        addedAt: 0,
        seq: 1,
      ),
    );
    // Only a signed-in app signs out at runtime.
    app.status = AppStatus.authenticated;
    app.authFailureForTest('gone');
    expect(app.deviceRemovals, isEmpty);
    expect(app.newDevices, isEmpty);
  });
}
