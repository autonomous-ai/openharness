// #5612: a desk tab holds 128 harnesses, here as on the backend and the
// Desktop. Whatever the person does here, no write may take a harness out of a
// wide tab that the person did not name, and the 129th is refused in words.
import 'dart:convert';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/state/phone_desk.dart';

import 'agent_pager_fixture.dart';
import 'viewer_app_fixture.dart';
import 'voice_fakes.dart';

/// The desk as the backend keeps it: [deskMaxPanes] a tab.
class _WideBackend {
  _WideBackend(this.tabs);

  List<DeskTab> tabs;
  int _revision = 7;
  final List<Map<String, dynamic>> received = [];

  Map<String, dynamic> get _doc => {
    'revision': _revision,
    'tabs': [for (final tab in tabs) tab.toJson()],
  };

  Future<Map<String, dynamic>?> read() async => _doc;

  Future<Map<String, dynamic>?> write(List<Map<String, dynamic>> ops) async {
    received.addAll(ops);
    for (final op in ops) {
      final full =
          op['op'] == 'pane.add' &&
          (tabs.where((t) => t.id == op['tabId']).firstOrNull?.panes.length ??
                  0) >=
              deskMaxPanes;
      if (!full) tabs = applyDeskOps(tabs, [op]);
    }
    _revision++;
    return _doc;
  }

  DeskTab tab(String id) => tabs.singleWhere((t) => t.id == id);

  List<Map<String, dynamic>> get losses => [
    for (final op in received)
      if (op['op'] == 'pane.remove' || op['op'] == 'tab.close') op,
  ];
}

final _wideId = 'a' * 32;
final _smallId = 'b' * 32;

DeskTab _tab(String id, String name, Iterable<String> agents) => DeskTab(
  id: id,
  name: name,
  nameIsCustom: true,
  panes: [for (final a in agents) DeskPaneRef(machineId: 'm', agentId: a)],
);

void main() {
  for (final count in [21, 25, 64, 65, 100, 128]) {
    group('a desk tab of $count harnesses', () {
      late _WideBackend backend;
      late PhoneDesk desk;

      setUp(() async {
        backend = _WideBackend([
          _tab(_wideId, 'Wide', [for (var i = 0; i < count; i++) 'w$i']),
          _tab(_smallId, 'Small', ['s0']),
        ]);
        desk = PhoneDesk(
          read: backend.read,
          write: backend.write,
          onChanged: () {},
        );
        addTearDown(desk.dispose);
        desk.restore(_wideId);
        desk.ensure();
        await pumpEventQueue();
      });

      test('joined, the phone holds every harness and sends nothing', () {
        expect(
          desk.tabs.singleWhere((t) => t.id == _wideId).panes,
          hasLength(count),
        );
        expect(backend.received, isEmpty);
      });

      test(
        'select, add, rename and an agent made in it keep every harness',
        () async {
          desk.select(_wideId);
          expect(
            desk.adopt((machineId: 'm', agentId: 'new')),
            count >= deskMaxPanes ? PhoneDesk.tabFullText : null,
          );
          expect(
            desk.addToTab(_wideId, (machineId: 'm', agentId: 'other')),
            count + 1 >= deskMaxPanes ? PhoneDesk.tabFullText : null,
          );
          desk.addToTab(_smallId, (machineId: 'm', agentId: 's1'));
          desk.renameTab(_wideId, 'Team');
          desk.select(null);
          await pumpEventQueue();

          final grown = min(count + 2, deskMaxPanes);
          expect(backend.losses, isEmpty);
          expect(backend.tab(_wideId).panes, hasLength(grown));
          expect(backend.tab(_wideId).name, 'Team');
          expect(backend.tab(_smallId).panes, hasLength(2));
          expect(
            desk.tabs.singleWhere((t) => t.id == _wideId).panes,
            hasLength(grown),
          );
        },
      );

      test(
        'an agent deleted here leaves the tab alone, the rest stay',
        () async {
          desk.drop((machineId: 'm', agentId: 'w${count - 1}'));
          await pumpEventQueue();

          expect(backend.losses.map((op) => op['agentId']), ['w${count - 1}']);
          expect(backend.tab(_wideId).panes, hasLength(count - 1));
        },
      );

      test('closing the other tab closes that tab only', () async {
        desk.closeTab(_smallId);
        await pumpEventQueue();

        expect(backend.losses, [
          {'op': 'tab.close', 'id': _smallId},
        ]);
        expect(backend.tab(_wideId).panes, hasLength(count));
      });
    });
  }

  test('a full desk tab is refused in words that name 128', () {
    expect(
      PhoneDesk.tabFullText,
      'This tab holds 128 harnesses. Close one, then try again.',
    );
  });

  test('a local tab takes 128 harnesses and refuses the 129th', () async {
    final app = pagerApp(PagerConn());
    addTearDown(app.dispose);
    final ids = [for (var i = 0; i < 129; i++) 'h$i'];
    // No terminal opens: this is about the tab's room, not the streams.
    app.stateOf('m')!
      ..terminalCapabilityAvailable = false
      ..agents = [
        for (final id in ids)
          Agent(
            id: id,
            name: id,
            engine: 'claude',
            project: const AgentProject(name: 'work', cwd: '/work'),
            terminalAvailable: true,
          ),
      ];

    for (final id in ids.take(128)) {
      await app.assignAgentToPane(null, 'm', id);
    }
    expect(app.panes, hasLength(128));
    expect(app.lastError, isNull);

    await app.assignAgentToPane(null, 'm', ids.last);
    expect(app.panes, hasLength(128));
    expect(
      app.lastError,
      'This tab holds 128 harnesses. Open another tab to add more.',
    );
  });

  test('a saved tab of 129 harnesses restores 128', () async {
    final storage = MemoryKeyValueStore()
      ..values['swarm_layout_v1'] = jsonEncode({
        'version': 1,
        'activeId': 'wide',
        'swarms': [
          {
            'id': 'wide',
            'name': 'Wide',
            'panes': [
              for (var i = 0; i < 129; i++)
                {'machineId': 'm', 'agentId': 'h$i'},
            ],
          },
        ],
      });
    final rig = viewerApp(storage: storage);
    addTearDown(rig.app.dispose);

    await rig.app.restorePaneLayoutForTest();

    expect(rig.app.allPanes, hasLength(128));
  });
}
