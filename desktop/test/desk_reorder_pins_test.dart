// A reorder made on another computer reaching a window that has a pane
// pinned: the pin follows its pane, as on a local drag, so this window never
// lifts the pane back and writes the old order over the new one.
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/pane_preset.dart';

import 'support/desk_api.dart';
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

void main() {
  for (final list in [false, true]) {
    test('a reorder elsewhere keeps this window\'s pin with its pane '
        '(List: $list)', () async {
      final api = DeskApi();
      final app = createApp()..api = api;
      addTearDown(app.dispose);
      final p = [
        for (var i = 0; i < 3; i++)
          app.adoptSessionForTest(terminal('a$i', [])),
      ];
      await app.deskStartForTest();
      final tab = app.activeSwarm;
      if (list) app.setPreset(3, PanePreset.list);
      app.togglePinPane(p[0].id);
      await app.deskFlushForTest();
      expect(app.panes, p);
      expect(app.pinnedSlotFor(p[0]), 0);
      api.batches.clear();

      // Another computer moved a0 to the end.
      final onDesk = api.tab(tab.id)!;
      api.doc = DeskDoc(
        revision: api.doc.revision + 1,
        tabs: [
          onDesk.copyWith(
            panes: [onDesk.panes[1], onDesk.panes[2], onDesk.panes[0]],
          ),
        ],
      );
      await app.deskFetchForTest();
      await app.deskFlushForTest();

      expect(app.panes.map((pane) => pane.agentId), ['a1', 'a2', 'a0']);
      expect(app.pinnedSlotFor(p[0]), 2, reason: 'pinned where it landed');
      expect(api.tab(tab.id)!.panes.map((ref) => ref.agentId), [
        'a1',
        'a2',
        'a0',
      ]);
      expect(
        api.batches
            .expand((batch) => batch)
            .where((op) => op['op'] == 'pane.move'),
        isEmpty,
        reason: 'the order came from the desk; nothing to send back',
      );
      expect(tab.inList, list);
    });
  }
}
