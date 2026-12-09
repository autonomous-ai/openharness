// The picker's ways to add many harnesses at once refuse what a tab the desk
// keeps cannot hold (#4963, Task D4): the desk keeps [deskMaxPanes]
// harnesses a tab and drops a `pane.add` past them without a word, so a
// selection that does not fit is refused whole, before any is added.
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/swarm.dart';
import 'package:harness/state/swarm_navigation.dart';
import 'package:harness/state/swarm_search.dart';

import 'support/desk_api.dart';
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

const _fullCopy = 'This tab holds 20 harnesses. Close one, then try again.';

class _Fixture {
  _Fixture(this.app, this.api, this.tab);
  final AppNotifier app;
  final DeskApi api;

  /// The tab of 18 harnesses, `a0`…`a17`.
  final Swarm tab;

  int get harnesses => tab.panes.where((p) => p.agentId != null).length;

  /// Every `pane.add` the desk was sent into [tab] since the fixture.
  List<Map<String, dynamic>> get addsHere => [
    for (final op in api.batches.expand((batch) => batch))
      if (op['op'] == 'pane.add' && op['tabId'] == tab.id) op,
  ];

  /// The tab and the desk both still hold the 18, and nothing was sent.
  void holdsEighteen() {
    expect(harnesses, 18);
    expect(api.tab(tab.id)!.panes, hasLength(18));
    expect(addsHere, isEmpty);
  }
}

/// A desk tab of 18 adopted harnesses with the desk joined, and [extra]
/// adopted into a second tab, 'Trio', when given.
Future<_Fixture> _eighteen({List<String> extra = const []}) async {
  final api = DeskApi();
  final app = createApp(connected: true)..api = api;
  addTearDown(app.dispose);
  for (var i = 0; i < 18; i++) {
    app.adoptSessionForTest(terminal('a$i', []));
  }
  final tab = app.activeSwarm;
  if (extra.isNotEmpty) {
    app.newSwarm(name: 'Trio');
    for (final id in extra) {
      app.adoptSessionForTest(terminal(id, []));
    }
    app.selectSwarm(tab.id);
  }
  await app.deskStartForTest();
  await app.deskFlushForTest();
  expect(api.tab(tab.id)!.panes, hasLength(18));
  api.batches.clear();
  return _Fixture(app, api, tab);
}

void main() {
  test(
    'a group added to a desk tab that cannot hold it adds none and says why',
    () async {
      final f = await _eighteen(extra: ['a18', 'a19', 'a20']);
      final trio = f.app.swarms.singleWhere((s) => s.name == 'Trio');
      // The picker as it opens with no placement: the tab's row, then Add
      // here (⌘Enter) puts its harnesses into this tab.
      final search = SwarmSearchController(f.app, []);
      addTearDown(search.dispose);
      search.setQuery('Trio');
      final row = search.rows.singleWhere(
        (row) => row.id == swarmDestinationId(trio.id),
      );
      search.move(search.rows.indexOf(row) - search.cursor);
      // The picker takes it (44 tiles are free); the refusal is the tab's.
      final choice = search.addHere();
      expect(choice?.action, SwarmSearchAction.addHere);

      await expectLater(
        activateSwarmSearchSelection(
          f.app,
          choice!,
          destinationSwarmId: f.tab.id,
        ),
        throwsA(isA<SwarmFull>()),
      );
      await f.app.deskFlushForTest();

      expect(f.app.lastError, _fullCopy);
      expect(f.tab.panes.any((p) => p.agentId == 'a18'), isFalse);
      f.holdsEighteen();
    },
  );

  for (final joined in [true, false]) {
    test(
      joined
          ? 'a group of 21 opens in no new tab while the desk is joined'
          : 'signed out, a group of 21 opens in a tab of its own',
      () async {
        final app = createApp(connected: true)..api = DeskApi();
        addTearDown(app.dispose);
        final machine = app.machineStates['m']!;
        machine.agents = machine.agents.take(deskMaxPanes + 1).toList();
        app.adoptSessionForTest(terminal('a0', []));
        if (joined) await app.deskStartForTest();
        final tabs = app.swarms.length;

        final search = SwarmSearchController(app, []);
        addTearDown(search.dispose);
        search.setQuery('Test host');
        final group = search.rows.firstWhere((row) => row.isMachine);
        search.move(search.rows.indexOf(group) - search.cursor);
        expect(group.members, hasLength(deskMaxPanes + 1));

        final opened = await activateSwarmSearchSelection(
          app,
          SwarmSearchSelection(group),
          destinationSwarmId: app.activeSwarmId,
        );

        if (joined) {
          expect(search.canAccept, isFalse);
          expect(search.unavailableMessage, 'Open up to 20 harnesses at once');
          expect(opened, isFalse);
          expect(app.swarms, hasLength(tabs));
        } else {
          expect(search.canAccept, isTrue);
          expect(opened, isTrue);
          expect(app.swarms, hasLength(tabs + 1));
          expect(
            app.activeSwarm.panes.where((p) => p.agentId != null),
            hasLength(deskMaxPanes + 1),
          );
        }
      },
    );
  }

  test(
    'a group of 21 whose tab is open selects that tab while the desk is joined',
    () async {
      final app = createApp(connected: true)..api = DeskApi();
      addTearDown(app.dispose);
      final machine = app.machineStates['m']!;
      machine.agents = machine.agents.take(deskMaxPanes + 1).toList();
      // Its tab, from before the desk was joined: the desk reads it whole.
      for (var i = 0; i <= deskMaxPanes; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      final group = app.activeSwarm;
      app.newSwarm(name: 'Other');
      await app.deskStartForTest();
      final tabs = app.swarms.length;

      final search = SwarmSearchController(app, []);
      addTearDown(search.dispose);
      search.setQuery('Test host');
      final row = search.rows.firstWhere((row) => row.isMachine);
      search.move(search.rows.indexOf(row) - search.cursor);
      expect(row.members, hasLength(deskMaxPanes + 1));
      expect(search.canAccept, isTrue);

      final opened = await activateSwarmSearchSelection(
        app,
        SwarmSearchSelection(row),
        destinationSwarmId: app.activeSwarmId,
      );

      expect(opened, isTrue);
      expect(app.activeSwarm, same(group));
      expect(app.swarms, hasLength(tabs));
    },
  );
}
