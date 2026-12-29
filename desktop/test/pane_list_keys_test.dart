// The pane keys in a List tab (#5144): ⌘↑/⌘↓ step through the rows in order
// and wrap, ⇧⌘↑/⇧⌘↓ move the shown row one place, ⌘←/⌘→ stay inside the shown
// pane and its viewers (then the rail), and split and resize are off, as they
// are while zoomed. Outside List every key keeps the grid's spatial meaning.
import 'dart:ui' show Size;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';

const _machine = Machine(
  machineId: 'm',
  apiKey: '',
  authMode: MachineAuthMode.remote,
  name: 'prod-mac',
  status: 'online',
);

TerminalPane _web(int id, String owner) => TerminalPane(
  id: id,
  machineId: 'm',
  kind: PaneKind.web,
  ownerAgentId: owner,
);

/// [n] harnesses `a0`… with ids 0…, a rail with a machine in it, and the tab
/// in [preset] (List unless said otherwise), focused on the first pane.
AppNotifier _tab(int n, {PanePreset preset = PanePreset.list}) {
  final app = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
  );
  addTearDown(app.dispose);
  app.machines = [_machine];
  app.machineStates[_machine.machineId] = MachineState(_machine);
  for (var i = 0; i < n; i++) {
    app.panes.add(TerminalPane(id: i, machineId: 'm', agentId: 'a$i'));
  }
  app.setPreset(n, preset);
  app.focusedPaneId = 0;
  return app;
}

List<int> _ids(AppNotifier app) => [for (final pane in app.panes) pane.id];

void main() {
  test('⌘↓ and ⌘↑ walk the rows in order, and wrap', () {
    final app = _tab(4);
    expect(app.paneListShown, isTrue);
    final seen = <int?>[];
    for (var i = 0; i < 4; i++) {
      app.focusPaneVertically(1);
      seen.add(app.focusedPaneId);
    }
    expect(seen, [1, 2, 3, 0]);
    app.focusPaneVertically(-1);
    expect(app.focusedPaneId, 3);
  });

  test('a step from a viewer starts at its owner\'s row', () {
    final app = _tab(4);
    // a1's web viewer, drawn right of a1 when its row is shown.
    app.panes.insert(1, _web(10, 'a1'));
    app.focusPane(10);
    app.focusPaneVertically(1);
    expect(app.focusedPaneId, 2);
    app.focusPane(10);
    app.focusPaneVertically(-1);
    expect(app.focusedPaneId, 0);
  });

  test('a step while zoomed walks the rows, and the zoom follows', () {
    final app = _tab(3);
    app.toggleZoomPane();
    app.focusPaneVertically(1);
    expect(app.focusedPaneId, 1);
    expect(app.zoomedPaneId, 1);
  });

  test('⇧⌘↓ moves the selected row one place, and stops at the end', () {
    final app = _tab(4);
    app.movePaneDirection(dx: 0, dy: 1);
    expect(_ids(app), [1, 0, 2, 3]);
    app.movePaneDirection(dx: 0, dy: 1);
    app.movePaneDirection(dx: 0, dy: 1);
    expect(_ids(app), [1, 2, 3, 0]);
    app.movePaneDirection(dx: 0, dy: 1);
    expect(_ids(app), [1, 2, 3, 0], reason: 'nothing past the end');
    app.movePaneDirection(dx: 0, dy: -1);
    expect(_ids(app), [1, 2, 0, 3]);
    app.movePaneDirection(dx: 1, dy: 0);
    app.movePaneDirection(dx: -1, dy: 0);
    expect(_ids(app), [1, 2, 0, 3], reason: 'a row has no side neighbour');
    expect(app.focusedPaneId, 0, reason: 'the moved row stays shown');
  });

  test('⇧⌘↑ from a viewer moves its owner\'s row, viewer and all', () {
    final app = _tab(3);
    app.panes.insert(2, _web(10, 'a2'));
    app.focusPane(10);
    app.movePaneDirection(dx: 0, dy: -1);
    expect(_ids(app), [0, 10, 2, 1]);
    expect(app.focusedPaneId, 10);
  });

  test('⌘← and ⌘→ stay in the shown pane and its viewers, then the rail', () {
    final app = _tab(4);
    app.panes.insert(2, _web(10, 'a2'));
    app.focusPane(2);
    app.focusPaneHorizontally(1);
    expect(app.focusedPaneId, 10, reason: 'the viewer right of its pane');
    app.focusPaneHorizontally(1);
    expect(app.railFocused, isTrue, reason: 'never the next row');
    app.focusPaneHorizontally(-1);
    expect(app.railFocused, isFalse);
    expect(app.focusedPaneId, 10, reason: 'the group\'s last pane');
    app.focusPaneHorizontally(-1);
    expect(app.focusedPaneId, 2);
    app.focusPaneHorizontally(-1);
    expect(app.railFocused, isTrue);
    app.focusPaneHorizontally(1);
    expect(app.focusedPaneId, 2, reason: 'the group\'s first pane');

    // A row with no viewers: either way out is the rail, and back is the row.
    app.focusPane(3);
    app.focusPaneHorizontally(1);
    expect(app.railFocused, isTrue);
    app.focusPaneHorizontally(1);
    expect(app.focusedPaneId, 3);
    app.focusPaneHorizontally(-1);
    expect(app.railFocused, isTrue);
    app.focusPaneHorizontally(-1);
    expect(app.focusedPaneId, 3);
  });

  test('⌘← and ⌘→ with no rail come round the shown group', () {
    final app = _tab(3)..hasNavigationRail = false;
    app.panes.insert(1, _web(10, 'a1'));
    app.focusPane(1);
    app.focusPaneHorizontally(-1);
    expect(app.focusedPaneId, 10, reason: 'round to the viewer on the right');
    app.focusPaneHorizontally(1);
    expect(app.focusedPaneId, 1, reason: 'round to the pane on the left');
  });

  test('split and resize are off in List', () {
    final app = _tab(3);
    // As a laid-out grid would leave them: List must not split even then.
    app.activeSwarm
      ..arranged = PaneArrangement(PanePreset.defaultFor(3)!.tilesFor(3))
      ..arrangedMinimum = const Size(.05, .05);
    expect(app.preparePaneSplit(PaneResizeAxis.x), isNull);
    final resize = app.paneResizeRequest;
    app.beginPaneResize();
    expect(app.paneResizeRequest, resize);

    // The same tab as a grid splits and resizes.
    app.setPreset(3, PanePreset.defaultFor(3)!);
    app.activeSwarm
      ..arranged = PaneArrangement(PanePreset.defaultFor(3)!.tilesFor(3))
      ..arrangedMinimum = const Size(.05, .05);
    expect(app.preparePaneSplit(PaneResizeAxis.x), isNotNull);
    app.beginPaneResize();
    expect(app.paneResizeRequest, resize + 1);
  });

  test('outside List the keys are the grid\'s', () {
    final app = _tab(4, preset: PanePreset.quad);
    expect(app.paneListShown, isFalse);
    app.focusPaneVertically(1);
    expect(app.focusedPaneId, 2, reason: 'down in a 2×2 is the tile below');
    app.movePaneDirection(dx: 0, dy: -1);
    expect(_ids(app), [2, 1, 0, 3], reason: 'a swap');
  });
}
