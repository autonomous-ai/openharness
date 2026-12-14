import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/desk_sync.dart';

import 'viewer_app_fixture.dart';

/// When the phone reads the desk (#5312): `desk_changed` pushes, a machine's connect, the return
/// from a pocket, and a 15-minute safety net in front of someone. A push reaches the phone only
/// over a machine's relay socket, so a machine that connects may carry news the phone missed.
void main() {
  final epoch = DateTime.utc(2026, 12, 14, 12);

  /// A signed-in phone with one machine, `m`, not yet connected, and a desk of one tab, on a fake
  /// clock. The machine-list re-reads are put a day off, so nothing else on a timer runs.
  ViewerRig phone(FakeAsync async) {
    final rig = viewerApp();
    rig.app.syncClock = () => async.getClock(epoch).now();
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.api.deskTabs = const [DeskTab(id: 't1', name: 'Desktop', panes: [])];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('a')],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    rig.app
      ..deafMachineListInterval = const Duration(days: 1)
      ..asleepMachineListInterval = const Duration(days: 1)
      ..asleepMachinesListInterval = const Duration(days: 1)
      ..noMachineListInterval = const Duration(days: 1);
    rig.app.bootstrap();
    async.flushMicrotasks();
    expect(rig.api.deskReads, 1, reason: 'the sign-in joins the desk');
    return rig;
  }

  void connect(FakeAsync async, ViewerRig rig) {
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    async.flushMicrotasks();
  }

  test('a machine that connects reads the desk', () {
    fakeAsync((async) {
      final rig = phone(async);

      connect(async, rig);
      expect(rig.api.deskReads, 2);

      rig.app.dispose();
    });
  });

  test('a machine that connects in a pocket reads nothing; the return reads '
      'once', () {
    fakeAsync((async) {
      final rig = phone(async);

      rig.app.handleAppPaused();
      connect(async, rig);
      async.elapse(const Duration(hours: 1));
      expect(rig.api.deskReads, 1);

      rig.app.handleAppResumed();
      async.flushMicrotasks();
      expect(rig.api.deskReads, 2);

      rig.app.dispose();
    });
  });

  test('an idle phone in front reads the desk every 15 minutes, not every 15 '
      'seconds', () {
    fakeAsync((async) {
      final rig = phone(async);
      connect(async, rig);
      final before = rig.api.deskReads;

      async.elapse(const Duration(hours: 1));
      expect(rig.api.deskReads - before, 4);

      rig.app.dispose();
    });
  });
}
