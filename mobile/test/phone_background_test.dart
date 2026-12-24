import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/machine_cache.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/core/snapshot_store.dart';
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/phone_status.dart';
import 'package:harness_mobile/state/app_state.dart';

import 'viewer_app_fixture.dart';

/// Background (#6127): an agent whose turn is over while its commands still run. Its computer sends
/// the count on the agent's frame; [phoneActivityOf] alone makes the word of it.
void main() {
  Agent agentOf(AppNotifier app, String machineId, [String id = 'a']) =>
      app.stateOf(machineId)!.agents.firstWhere((agent) => agent.id == id);

  PhoneActivity activityOf(ViewerRig rig, [String machineId = 'm']) =>
      phoneActivityOf(rig.app.stateOf(machineId)!, agentOf(rig.app, machineId));

  /// The agent's frame as its computer sends it, with [background] on it where one is given.
  Future<void> frame(
    ViewerRig rig, {
    String machineId = 'm',
    Object? background,
  }) => push(rig, machineId, 'agent_synced', {
    'agent': agentJson('a', extra: {'background': ?background}),
  });

  Future<ViewerRig> phone([List<String> machines = const ['m']]) async {
    final rig = await signedInWith({
      for (final machine in machines) machine: ['a'],
    });
    addTearDown(rig.app.dispose);
    return rig;
  }

  group('the rule', () {
    test('a count makes an idle agent Background, and an old one Idle again '
        'once it goes', () async {
      final rig = await phone();
      expect(activityOf(rig), PhoneActivity.idle);

      await frame(rig, background: {'count': 1});
      expect(activityOf(rig), PhoneActivity.background);

      await frame(rig);
      expect(activityOf(rig), PhoneActivity.idle);
    });

    test('a turn at work with a count is Working, and Background only with '
        'waits', () async {
      final rig = await phone();
      await push(rig, 'm', 'turn_started', {'agentId': 'a'});
      expect(activityOf(rig), PhoneActivity.working);

      await frame(rig, background: {'count': 1});
      expect(activityOf(rig), PhoneActivity.working);

      await frame(rig, background: {'count': 1, 'waits': 'yes'});
      expect(activityOf(rig), PhoneActivity.working);

      await frame(rig, background: {'count': 1, 'waits': true});
      expect(activityOf(rig), PhoneActivity.background);
    });

    test('what the mic, the chat and Stop read says a waiting agent is in its '
        'turn', () async {
      final rig = await phone();
      await push(rig, 'm', 'turn_started', {'agentId': 'a'});
      await frame(rig, background: {'count': 1, 'waits': true});
      await push(rig, 'm', 'turn_heartbeat', {'agentId': 'a'});

      expect(activityOf(rig), PhoneActivity.background);
      expect(rig.app.agentIsProcessing('m', 'a'), isTrue);
      expect(agentIndex(rig.app).single.isWorking, isTrue);
    });

    test('a count that is no count is none', () async {
      final rig = await phone();
      for (final background in [
        {'count': 0},
        {'count': -1},
        {'count': 1.5},
        {'count': '2'},
        {'count': null},
        {'waits': true},
        <String, Object?>{},
        <Object?>[],
        '1',
        1,
      ]) {
        await frame(rig, background: background);
        expect(activityOf(rig), PhoneActivity.idle, reason: '$background');
      }
    });

    test('the same agent id on another computer keeps its own', () async {
      final rig = await phone(['m', 'n']);
      await frame(rig, machineId: 'n', background: {'count': 1});

      expect(activityOf(rig, 'n'), PhoneActivity.background);
      expect(activityOf(rig, 'm'), PhoneActivity.idle);
    });
  });

  test('agentsEqual sees a changed count and a changed waits', () {
    Agent agent(Object? background) =>
        Agent.fromJson(agentJson('a', extra: {'background': ?background}));
    bool same(Object? a, Object? b) =>
        AppNotifier.agentsEqual([agent(a)], [agent(b)]);

    expect(same({'count': 1}, {'count': 1}), isTrue);
    expect(same({'count': 1}, {'count': 2}), isFalse);
    expect(same({'count': 1}, {'count': 1, 'waits': true}), isFalse);
    expect(same({'count': 1}, null), isFalse);
    expect(same({'count': 0}, null), isTrue);
  });

  test('a new name keeps the count', () async {
    final rig = await phone();
    await frame(rig, background: {'count': 2, 'waits': true});
    await push(rig, 'm', 'agent_renamed', {'agentId': 'a', 'name': 'other'});

    final agent = agentOf(rig.app, 'm');
    expect(agent.name, 'other');
    expect(agent.background, const AgentBackground(2, waits: true));
  });

  test('the count is never written to the phone, from a list or a '
      'frame', () async {
    final store = MemorySnapshotStore();
    final rig = viewerApp(machineCache: MachineCache(store: store));
    addTearDown(rig.app.dispose);
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [
        agentJson(
          'a',
          extra: {
            'background': {'count': 1},
          },
        ),
      ],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    await rig.app.bootstrap();
    await settle();
    expect(activityOf(rig), PhoneActivity.background);
    expect(await store.read(), contains('"id":"a"'));
    expect(await store.read(), isNot(contains('background')));

    await push(rig, 'm', 'agent_synced', {
      'agent': agentJson(
        'a',
        name: 'renamed',
        extra: {
          'background': {'count': 2},
        },
      ),
    });
    rig.app.handleAppInactive();
    await settle();
    expect(await store.read(), contains('"name":"renamed"'));
    expect(await store.read(), isNot(contains('background')));
  });
}
