import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/desk_sync.dart' show deskMaxPanes;
import 'package:harness/state/pane_layout_store.dart';

import 'swarm_state_test.dart' show MemoryStore;

void main() {
  test('clone tiles round-trip under their own key, and an older layout is untouched', () async {
    final storage = MemoryStore();
    const layout = '{"version":1,"activeId":"swarm-1","swarms":[]}';
    storage.values['swarm_layout_v1'] = layout;
    final store = PaneLayoutStore(storage: storage);
    const record = ClonePaneRecord(
      machineId: 'm',
      swarmId: 'swarm-1',
      index: 1,
      creationId: 'c1',
      repository: 'owner/big-repo',
      engine: 'codex',
    );

    await store.saveClonePanes([record]);
    expect(storage.values['swarm_layout_v1'], layout);
    expect(jsonDecode(storage.values['clone_panes_v1']!), [
      {
        'machineId': 'm',
        'swarmId': 'swarm-1',
        'index': 1,
        'creationId': 'c1',
        'repository': 'owner/big-repo',
        'engine': 'codex',
      },
    ]);
    expect(await PaneLayoutStore(storage: storage).loadClonePanes(), [record]);

    // Malformed entries are dropped; a tab holds at most the desk's tiles.
    storage.values['clone_panes_v1'] = jsonEncode([
      {...record.toJson(), 'index': -1},
      {...record.toJson(), 'repository': 'not a repository'},
      {...record.toJson()}..remove('engine'),
      'nonsense',
      for (var i = 0; i < deskMaxPanes + 2; i++)
        {...record.toJson(), 'creationId': 'c$i'},
      {...record.toJson(), 'swarmId': 'swarm-2'},
    ]);
    final loaded = await store.loadClonePanes();
    expect(
      loaded.where((r) => r.swarmId == 'swarm-1'),
      hasLength(deskMaxPanes),
    );
    expect(loaded.where((r) => r.swarmId == 'swarm-2'), hasLength(1));

    // Nothing saved, or a file that is not a list, is no tiles.
    storage.values.remove('clone_panes_v1');
    expect(await store.loadClonePanes(), isEmpty);
    storage.values['clone_panes_v1'] = '{';
    expect(await store.loadClonePanes(), isEmpty);
  });
}
