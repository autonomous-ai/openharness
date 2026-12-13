// A Desktop older than the List layout reads `list` as an id it does not know.
// It draws the count's default grid in the desk's pane order and writes its
// own reading back, so List turns back into the grid on every computer while
// such a Desktop is signed in (accepted for one release window, #5144).
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/pane_preset.dart';

import 'support/desk_api.dart';
import 'swarm_state_test.dart' show createApp;

void main() {
  test('a desk layout id this Desktop does not know draws the default grid in the desk\'s order, and is written back without it', () async {
    final id = newDeskId();
    final order = ['a3', 'a1', 'a0', 'a2'];
    final api = DeskApi()
      ..doc = DeskDoc(
        revision: 1,
        tabs: [
          DeskTab(
            id: id,
            name: 'Work',
            nameIsCustom: true,
            panes: [
              for (final a in order) DeskPaneRef(machineId: 'm', agentId: a),
            ],
            layout: DeskLayout(
              presets: {for (var n = 2; n <= 20; n++) '$n': 'zzz-unknown'},
            ),
          ),
        ],
      );
    final app = createApp()..api = api;
    addTearDown(app.dispose);

    await app.deskStartForTest();
    app.selectSwarm(id);
    await app.deskFlushForTest();

    expect(app.presetFor(4), PanePreset.quad);
    expect(app.activeSwarm.panes.map((p) => p.agentId), order);
    final layouts = [
      for (final op in api.batches.expand((batch) => batch))
        if (op['op'] == 'tab.layout' && op['id'] == id) op,
    ];
    expect(layouts, isNotEmpty, reason: 'its reading is written back');
    expect(layouts.last.toString(), isNot(contains('zzz-unknown')));
    expect(
      api.tab(id)!.layout?.presets.values ?? const <String>[],
      isNot(contains('zzz-unknown')),
    );
    expect(api.tab(id)!.panes.map((p) => p.agentId), order);
  });
}
