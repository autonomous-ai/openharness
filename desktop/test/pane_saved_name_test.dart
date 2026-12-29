// An empty tile is titled with its agent's name as this computer last knew it (#6188), so a tab
// opened while another computer is off still says which agent is which. The name is kept in this
// computer's own layout file only: never in the desk every computer shares.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_layout_store.dart';
import 'package:harness/widgets/pane_name.dart';
import 'package:harness/ws/ws_conn.dart';

class _MemoryStore implements LocalKeyValueStore {
  final Map<String, String> values = {};
  @override
  Future<String?> read(String key) async => values[key];
  @override
  Future<void> write(String key, String value) async => values[key] = value;
  @override
  Future<void> delete(String key) async => values.remove(key);
}

/// The other computer's socket: its agent list is [agents].
class _Link extends WsConn {
  _Link()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm1',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  List<Map<String, dynamic>> agents = [];
  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => type == 'agents_list' ? {'agents': agents} : {};
}

Map<String, dynamic> _agentJson(String name) => {
  'id': 'a',
  'name': name,
  'engine': 'claude',
  'terminal': {
    'runtimes': [
      {'backend': 'tmux', 'paneId': '%1'},
    ],
  },
};

const _m1 = Machine(
  machineId: 'm1',
  apiKey: '',
  authMode: MachineAuthMode.remote,
  name: 'build-box',
  status: 'online',
);

AppNotifier _app(_MemoryStore storage, {_Link? link}) => AppNotifier(
  config: AppConfig.dev,
  authSession: AuthSession(),
  configStore: null,
  paneLayoutStore: PaneLayoutStore(storage: storage),
  connectionForTest: link == null ? null : (_) => link,
);

MachineState _machine(AppNotifier app, {required bool online, String? name}) {
  app.machines = [_m1];
  return app.machineStates['m1'] = MachineState(_m1)
    // Off keeps the tile from dialling out.
    ..nodeOnline = online ? null : false
    ..agentLoadStatus = AgentLoadStatus.loaded
    ..agents = [if (name != null) Agent.fromJson(_agentJson(name))];
}

List<dynamic> _savedPanes(_MemoryStore storage) =>
    (jsonDecode(storage.values['swarm_layout_v1']!)['swarms'] as List)
        .expand((swarm) => swarm['panes'] as List)
        .toList();

void main() {
  test('the layout file keeps the name, and the desk does not', () async {
    final storage = _MemoryStore();
    final app = _app(storage);
    _machine(app, online: false, name: 'Build fixer');
    await app.assignAgentToPane(null, 'm1', 'a');
    await Future<void>.delayed(Duration.zero);

    expect(_savedPanes(storage).single['agentName'], 'Build fixer');
    // The desk's pane is a machine and an agent, nothing more (DeskPaneRef).
    expect(
      jsonEncode(app.deskSyncForTest.pending),
      isNot(contains('Build fixer')),
    );
    app.dispose();
  });

  test(
    'opened while the other computer is off: the tile has its agent\'s name',
    () async {
      final storage = _MemoryStore();
      final first = _app(storage);
      _machine(first, online: false, name: 'Build fixer');
      await first.assignAgentToPane(null, 'm1', 'a');
      await Future<void>.delayed(Duration.zero);
      first.dispose();

      final again = _app(storage);
      await again.restorePaneLayoutForTest();
      // Its computer is off and has told this run nothing.
      _machine(again, online: false);
      final pane = again.allPanes.single;
      expect(paneName(again, pane), 'Build fixer');
      again.dispose();
    },
  );

  test('a renamed agent: the new name once its computer answers; gone with the agent', () async {
    final storage = _MemoryStore();
    final link = _Link();
    final app = _app(storage, link: link);
    final machine = _machine(app, online: false, name: 'Build fixer')
      ..connectionStatus = ConnectionStatus.connected;
    await app.assignAgentToPane(null, 'm1', 'a');
    await Future<void>.delayed(Duration.zero);

    link.agents = [_agentJson('Release notes')];
    await app.syncAgentsIfChangedForTest('m1');
    await Future<void>.delayed(Duration.zero);
    expect(_savedPanes(storage).single['agentName'], 'Release notes');

    link.agents = [];
    await app.syncAgentsIfChangedForTest('m1');
    await Future<void>.delayed(Duration.zero);
    expect(machine.agents, isEmpty);
    expect(_savedPanes(storage).single.containsKey('agentName'), isFalse);
    expect(paneName(app, app.allPanes.single), isNot('Build fixer'));
    app.dispose();
  });
}
