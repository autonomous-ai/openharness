import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/desk_groups.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/desk_sync.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';

/// The desk's tabs, as the phone's strip and its swipe see them.
///
/// The fixture's machine runs four agents — a, b, c, d — and every test below
/// is about which of them a given tab offers.
void main() {
  late PagerConn conn;

  setUp(() => conn = PagerConn());

  Future<AppNotifier> appWith(List<String> desktop, List<String> docker) async {
    final built = await deskApp(
      conn,
      tabs: [
        deskTab('t1', 'Desktop', desktop),
        deskTab('t2', 'Docker', docker),
      ],
    );
    addTearDown(built.dispose);
    return built;
  }

  List<String> agentsOf(DeskGroup group) => [
    for (final entry in group.entries) entry.agent.id,
  ];

  List<DeskGroup> groupsOf(AppNotifier built) =>
      deskGroups(built, visibleAgents(agentIndex(built)));

  test('each tab holds its own agents, in the tab\'s order', () async {
    final built = await appWith(['b', 'a'], ['c']);

    final groups = groupsOf(built);

    expect([for (final group in groups) group.name], ['Desktop', 'Docker']);
    expect(agentsOf(groups[0]), ['b', 'a']);
    expect(agentsOf(groups[1]), ['c']);
  });

  test('the agents no tab holds are in no group — there is no Other', () async {
    final built = await appWith(['a'], ['b']);

    expect(
      [for (final group in groupsOf(built)) group.name],
      ['Desktop', 'Docker'],
    );
    expect(isUntabbed(built, (machineId: 'm', agentId: 'c')), isTrue);
    expect(isUntabbed(built, (machineId: 'm', agentId: 'a')), isFalse);
  });

  test('an account with no tabs gets one group over every agent', () async {
    final built = await deskApp(conn);
    addTearDown(built.dispose);

    final groups = groupsOf(built);

    expect(groups, hasLength(1));
    expect(groups.single.name, kEveryAgentGroupName);
    expect(agentsOf(groups.single), ['a', 'b', 'c', 'd']);
  });

  test('a tab naming agents this phone cannot reach is drawn empty', () async {
    final built = await appWith(['nobody'], ['c']);

    final groups = groupsOf(built);

    expect(groups[0].isEmpty, isTrue);
    expect(agentsOf(groups[1]), ['c']);
    expect(groups, hasLength(2));
  });

  test(
    'the tab the phone is in is the one holding the agent on screen',
    () async {
      final built = await appWith(['a'], ['c']);
      final groups = groupsOf(built);

      final active = activeDeskGroup(built, groups, (
        machineId: 'm',
        agentId: 'c',
      ));

      expect(active.name, 'Docker');
    },
  );

  test('an agent on two tabs stays in the one the phone chose', () async {
    final built = await appWith(['a', 'c'], ['c']);
    final groups = groupsOf(built);
    const showing = (machineId: 'm', agentId: 'c');

    // Nothing chosen yet: the desk's own order settles it.
    expect(activeDeskGroup(built, groups, showing).name, 'Desktop');

    built.selectDeskTab('t2');
    expect(activeDeskGroup(built, groups, showing).name, 'Docker');
  });

  test('a tab of more harnesses than the desk holds keeps every one', () async {
    // Another surface (the TUI, a later backend) may hold more than the
    // desk's 20; the phone shows them all rather than drop any.
    final ids = [for (var i = 0; i < deskMaxPanes + 1; i++) 'agent-$i'];
    final built = pagerApp(conn);
    addTearDown(built.dispose);
    built.stateOf('m')!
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
    built.api = DeskApi(tabs: [deskTab('t1', 'Desktop', ids)]);
    await syncDesk(built);

    final groups = groupsOf(built);

    expect(groups, hasLength(1));
    expect(agentsOf(groups.single), ids);
  });

  test('with nothing on screen the tab last chosen holds the strip', () async {
    final built = await appWith(['a'], ['c']);
    final groups = groupsOf(built);

    built.selectDeskTab('t2');

    expect(activeDeskGroup(built, groups, null).name, 'Docker');
  });

  test(
    "a tab's filter knows each agent's place, in the desk's order",
    () async {
      final built = await appWith(['b', 'd', 'a'], ['c']);
      final desktop = deskTabFilters(built).first;
      final entries = {
        for (final entry in agentIndex(built)) entry.agent.id: entry,
      };

      expect(desktop.placeOf(entries['b']!), 0);
      expect(desktop.placeOf(entries['d']!), 1);
      expect(desktop.placeOf(entries['a']!), 2);
      expect(desktop.placeOf(entries['c']!), isNull);
    },
  );

  group('a tab nobody named takes what most of its agents share', () {
    Future<AppNotifier> named(List<DeskTab> tabs) async {
      final built = await deskApp(conn, tabs: tabs);
      addTearDown(built.dispose);
      return built;
    }

    /// Every fixture agent is Claude Code in `work` on `Test host`; [engines]
    /// and [projects] make some of them something else.
    void recast(
      AppNotifier built, {
      Map<String, String> engines = const {},
      Map<String, String> projects = const {},
    }) {
      built.stateOf('m')!.agents = [
        for (final agent in built.stateOf('m')!.agents)
          Agent(
            id: agent.id,
            name: agent.name,
            engine: engines[agent.id] ?? agent.engine,
            project: AgentProject(
              name: projects[agent.id] ?? agent.project!.name,
              cwd: '/${projects[agent.id] ?? agent.project!.name}',
            ),
            terminalAvailable: agent.terminalAvailable,
          ),
      ];
    }

    test(
      'agents of one type name it by that type, as the desktop does',
      () async {
        final built = await named([
          deskTab('t1', 'Untitled Tab', ['c', 'a'], custom: false),
        ]);

        // Type, project and machine each hold both agents: the stronger trait wins.
        expect(groupsOf(built).single.name, 'code');
      },
    );

    test('the trait most of its agents share beats a stronger one', () async {
      final built = await named([
        deskTab('t1', 'Untitled Tab', ['a', 'b'], custom: false),
      ]);
      recast(built, engines: {'a': 'terminal'});

      expect(groupsOf(built).single.name, 'work');
    });

    test('a tie goes to what the other tabs do not share', () async {
      final built = await named([
        deskTab('t1', 'Untitled Tab', ['a', 'b'], custom: false),
        deskTab('t2', 'Untitled Tab', ['c', 'd'], custom: false),
      ]);
      recast(built, projects: {'c': 'site', 'd': 'site'});

      expect(
        [for (final group in groupsOf(built)) group.name],
        ['work', 'site'],
      );
    });

    test('a name somebody chose stands', () async {
      final built = await named([
        deskTab('t1', 'Docker', ['c']),
      ]);

      expect(groupsOf(built).single.name, 'Docker');
    });

    test('a tab with nothing to vote is the placeholder', () async {
      final built = await named([
        deskTab('t1', 'Untitled Tab', [], custom: false),
      ]);

      expect(deskTabNames(built), {'t1': 'New Tab'});
    });

    test(
      'legacy automatic names are never shown, explicit names stand',
      () async {
        const legacy = [
          'New Swarm',
          'New swarm',
          'New tab',
          'New Tab',
          'Untitled Tab',
          'New Harness',
          'New Agent',
        ];
        final built = await named([
          for (final (i, name) in legacy.indexed) ...[
            deskTab('auto$i', name, [], custom: false),
            deskTab('chosen$i', name, []),
          ],
        ]);

        final names = deskTabNames(built);
        for (final (i, name) in legacy.indexed) {
          expect(names['auto$i'], 'New Tab');
          expect(names['chosen$i'], name);
        }
      },
    );
  });
}
