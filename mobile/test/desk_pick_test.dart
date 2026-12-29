import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/last_opened_agent.dart';
import 'package:harness_mobile/state/app_state.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';
import 'viewer_app_fixture.dart' as viewer;
import 'voice_fakes.dart';

/// A desk whose first read waits until the test lets it answer: the launch
/// before the network has.
class _SlowDeskApi extends DeskApi {
  _SlowDeskApi({super.tabs});

  final gate = Completer<void>();

  @override
  Future<Map<String, dynamic>?> desk() async {
    await gate.future;
    return doc;
  }
}

/// The tab picked — Find's chip and Home's tab alike — is one value, kept
/// across launches in `phone_last_tab_v1`, with no value for All.
void main() {
  const key = 'phone_last_tab_v1';

  late MemoryKeyValueStore store;

  setUp(() => store = MemoryKeyValueStore());

  Future<AppNotifier> app() async {
    final app = await deskApp(
      PagerConn(),
      opensTerminals: false,
      tabs: [
        deskTab('t1', 'Desktop', ['a', 'b']),
        deskTab('t2', 'Docker', ['c']),
      ],
      storage: store,
    );
    addTearDown(app.dispose);
    return app;
  }

  /// Another computer closes Docker, and this phone reads the desk again.
  Future<void> closeDockerElsewhere(AppNotifier app) async {
    final api = deskApiOf(app);
    api.tabs = [api.tabs.first];
    api.revision++;
    await syncDesk(app);
  }

  test('a pick is kept in phone_last_tab_v1, and All removes it', () async {
    final shown = await app();

    shown.selectDeskTab('t2');
    await pumpEventQueue();
    expect(store.values[key], 't2');

    shown.selectDeskTab(null);
    await pumpEventQueue();
    expect(store.values.containsKey(key), isFalse);
    expect(shown.activeDeskTabId, isNull);
  });

  test('before the desk has answered, the pick read back stands; once it has, '
      'an id it does not have reads as All', () async {
    store.values[key] = 'gone';
    final shown = pagerApp(PagerConn(), storage: store);
    addTearDown(shown.dispose);
    final api = _SlowDeskApi(
      tabs: [
        deskTab('t1', 'Desktop', ['a']),
      ],
    );
    shown.api = api;

    shown.restoreDeskTab('gone');
    unawaited(shown.deskSyncForTest());
    expect(shown.deskSettled, isFalse);
    expect(shown.activeDeskTabId, 'gone');

    api.gate.complete();
    await pumpEventQueue();
    shown.handleAppPaused();

    expect(shown.deskSettled, isTrue);
    expect(shown.activeDeskTabId, isNull);
    // Reading never writes: the next launch judges the kept id afresh.
    expect(store.values[key], 'gone');
  });

  test('a tab closed on another computer reads as All, and the kept pick is left alone', () async {
    final shown = await app();
    shown.selectDeskTab('t2');
    await pumpEventQueue();

    await closeDockerElsewhere(shown);
    await pumpEventQueue();

    expect(shown.activeDeskTabId, isNull);
    expect(store.values[key], 't2');
  });

  group('an agent opened', () {
    test('on All moves nothing', () async {
      final shown = await app();

      expect(shown.noteDeskTab('t2'), isTrue);
      await pumpEventQueue();

      expect(shown.activeDeskTabId, isNull);
      expect(store.values.containsKey(key), isFalse);
    });

    test('inside the picked tab moves nothing', () async {
      final shown = await app();
      shown.selectDeskTab('t1');

      expect(shown.noteDeskTab('t1'), isTrue);

      expect(shown.activeDeskTabId, 't1');
    });

    test('outside the picked tab moves the pick to its tab, or to All when no tab holds it', () async {
      final shown = await app();
      shown.selectDeskTab('t1');

      expect(shown.noteDeskTab('t2'), isTrue);
      await pumpEventQueue();
      expect(shown.activeDeskTabId, 't2');
      expect(store.values[key], 't2');

      expect(shown.noteDeskTab(null), isTrue);
      await pumpEventQueue();
      expect(shown.activeDeskTabId, isNull);
      expect(store.values.containsKey(key), isFalse);
    });

    test('before the desk has answered is not judged yet', () async {
      store.values[key] = 't2';
      final shown = pagerApp(PagerConn(), storage: store);
      addTearDown(shown.dispose);
      shown.restoreDeskTab('t2');

      expect(shown.noteDeskTab(null), isFalse);
      await pumpEventQueue();
      expect(store.values[key], 't2');

      shown.api = DeskApi(
        tabs: [
          deskTab('t1', 'Desktop', ['a', 'b']),
          deskTab('t2', 'Docker', ['c']),
        ],
      );
      await syncDesk(shown);
      expect(shown.activeDeskTabId, 't2');
    });

    test('with the picked tab closed elsewhere moves nothing: that pick reads as All', () async {
      final shown = await app();
      shown.selectDeskTab('t2');
      await closeDockerElsewhere(shown);

      expect(shown.noteDeskTab('t1'), isTrue);
      await pumpEventQueue();

      expect(shown.activeDeskTabId, isNull);
      expect(store.values[key], 't2');
    });
  });

  test('the tab holding an agent: the pick when it holds it, else the first shown, else none', () async {
    final shown = await deskApp(
      PagerConn(),
      opensTerminals: false,
      tabs: [
        deskTab('t1', 'Desktop', ['a', 'b']),
        deskTab('t2', 'Docker', ['c', 'a']),
      ],
      storage: store,
    );
    addTearDown(shown.dispose);
    AgentRef agent(String id) => (machineId: 'm', agentId: id);

    expect(shown.deskTabHolding(agent('a')), 't1');

    shown.selectDeskTab('t2');
    expect(shown.deskTabHolding(agent('a')), 't2');
    expect(shown.deskTabHolding(agent('b')), 't1');
    expect(shown.deskTabHolding(agent('d')), isNull);
  });

  test('a profile change does not turn a tab closed elsewhere into the first shown tab', () async {
    final shown = await app();
    shown.selectDeskTab('t2');
    await closeDockerElsewhere(shown);

    shown.setMachineProfile('m');

    expect(shown.activeDeskTabId, isNull);
  });

  test('signing out clears the kept pick', () async {
    final rig = viewer.viewerApp(storage: store);
    addTearDown(rig.app.dispose);
    rig.api.deskTabs = [
      deskTab('t1', 'Desktop', ['a']),
      deskTab('t2', 'Docker', ['c']),
    ];
    rig.api.onMachines = () async => [viewer.remoteMachine('m')];
    await rig.app.bootstrap();
    await rig.app.deskSyncForTest();
    rig.app.handleAppPaused();
    await viewer.settle();

    rig.app.selectDeskTab('t2');
    await pumpEventQueue();
    expect(store.values[key], 't2');

    await rig.app.logout();
    await pumpEventQueue();

    expect(store.values.containsKey(key), isFalse);
    expect(rig.app.activeDeskTabId, isNull);
  });

  test('signing out before the kept pick is read back clears it too', () async {
    store.values[key] = 't2';
    final rig = viewer.viewerApp(storage: store);
    addTearDown(rig.app.dispose);
    rig.api.onMachines = () async => [viewer.remoteMachine('m')];
    await rig.app.bootstrap();
    await viewer.settle();
    // No home screen has read the pick back yet: nothing is picked in memory.
    expect(rig.app.activeDeskTabId, isNull);

    await rig.app.logout();
    await pumpEventQueue();

    expect(store.values.containsKey(key), isFalse);
  });
}
