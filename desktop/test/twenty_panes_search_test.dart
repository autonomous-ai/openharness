// The picker's ways to add many harnesses at once refuse what a tab cannot
// hold (#4963, Task D4; one cap of 128 since #5612): the desk keeps
// [deskMaxPanes] harnesses a tab and drops a `pane.add` past them without a
// word, so a selection that does not fit is refused whole, before any is
// added.
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/harness_placement.dart';
import 'package:harness/state/swarm.dart';
import 'package:harness/state/swarm_navigation.dart';
import 'package:harness/state/swarm_search.dart';

import 'support/desk_api.dart';
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

const _fullCopy = 'This tab holds 128 harnesses. Open another tab to add more.';

/// The harnesses of the fixture's tab: room for two more.
const _held = deskMaxPanes - 2;

class _Fixture {
  _Fixture(this.app, this.api, this.tab);
  final AppNotifier app;
  final DeskApi api;

  /// The tab of [_held] harnesses, `a0` on.
  final Swarm tab;

  int get harnesses => tab.panes.where((p) => p.agentId != null).length;

  /// Every `pane.add` the desk was sent into [tab] since the fixture.
  List<Map<String, dynamic>> get addsHere => [
    for (final op in api.batches.expand((batch) => batch))
      if (op['op'] == 'pane.add' && op['tabId'] == tab.id) op,
  ];

  /// The tab and the desk both still hold the [_held], and nothing was sent.
  void holdsAll() {
    expect(harnesses, _held);
    expect(api.tab(tab.id)!.panes, hasLength(_held));
    expect(addsHere, isEmpty);
  }
}

/// A desk tab of [_held] adopted harnesses with the desk joined, and [extra]
/// adopted into a second tab, 'Trio', when given.
Future<_Fixture> _nearlyFull({List<String> extra = const []}) async {
  final api = DeskApi();
  final app = createApp(connected: true, agents: deskMaxPanes + 1)..api = api;
  addTearDown(app.dispose);
  for (var i = 0; i < _held; i++) {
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
  expect(api.tab(tab.id)!.panes, hasLength(_held));
  api.batches.clear();
  return _Fixture(app, api, tab);
}

void main() {
  test(
    'a group added to a desk tab that cannot hold it adds none and says why',
    () async {
      final f = await _nearlyFull(
        extra: [for (var i = _held; i <= deskMaxPanes; i++) 'a$i'],
      );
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
      // One count bounds the tab, so the picker counts as the tab does: two
      // tiles are free, and it does not take three.
      expect(search.addHere(), isNull);

      // Asked another way, the tab refuses it whole.
      await expectLater(
        activateSwarmSearchSelection(
          f.app,
          SwarmSearchSelection(row, SwarmSearchAction.addHere),
          destinationSwarmId: f.tab.id,
        ),
        throwsA(isA<SwarmFull>()),
      );
      await f.app.deskFlushForTest();

      expect(f.app.lastError, _fullCopy);
      expect(f.tab.panes.any((p) => p.agentId == 'a$_held'), isFalse);
      f.holdsAll();
    },
  );

  for (final joined in [true, false]) {
    test(
      joined
          ? 'a new tab takes 128 harnesses while the desk is joined'
          : 'signed out, a new tab takes 128 harnesses too',
      () async {
        final app = createApp(connected: true)..api = DeskApi();
        addTearDown(app.dispose);
        if (joined) await app.deskStartForTest();
        final search = SwarmSearchController(
          app,
          [],
          adding: true,
          placement: HarnessPlacement.newTab,
        );
        addTearDown(search.dispose);

        expect(search.capacity, 128);
      },
    );
  }

  for (final joined in [true, false]) {
    test(
      joined
          ? 'a group of 129 opens in no new tab while the desk is joined'
          : 'signed out, a group of 129 opens in no new tab either',
      () async {
        final app = createApp(connected: true, agents: deskMaxPanes + 1)
          ..api = DeskApi();
        addTearDown(app.dispose);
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

        expect(search.canAccept, isFalse);
        expect(search.unavailableMessage, 'Open up to 128 harnesses at once');
        expect(opened, isFalse);
        expect(app.swarms, hasLength(tabs));
      },
    );
  }

  test('a group of 129 whose tab is open selects that tab while the desk is joined', () async {
    final app = createApp(connected: true, agents: deskMaxPanes + 1)
      ..api = DeskApi();
    addTearDown(app.dispose);
    // Its tab, from a file past the cap: the desk reads it whole.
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
  });
}
