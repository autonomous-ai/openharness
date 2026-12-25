import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';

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
  late AppNotifier app;

  setUp(() {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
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
    expect(app.deviceRemovals, hasLength(1), reason: 'told once');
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
