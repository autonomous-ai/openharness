// #5664: a start from a repository is a tile on the desk while it clones —
// the tab's `clones`, beside its panes. The phone reads them, and replays the
// backend's two clone ops over the desk while its own writes are out.
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/desk_sync.dart';

final _c1 = 'c1'.padRight(32, '0');
final _c2 = 'c2'.padRight(32, '0');

DeskCloneRef _clone(String creationId, int index) => DeskCloneRef(
  machineId: 'm',
  creationId: creationId,
  repository: 'owner/big-repo',
  engine: 'codex',
  index: index,
);

DeskTab _tab(List<String> agents, [List<DeskCloneRef> clones = const []]) =>
    DeskTab(
      id: 't',
      name: 'Tab',
      panes: [for (final a in agents) DeskPaneRef(machineId: 'm', agentId: a)],
      clones: clones,
    );

void main() {
  test('a tab reads and writes its clones; one per start, malformed ones '
      'dropped', () {
    final tab = DeskTab.fromJson({
      'id': 't',
      'name': 'Tab',
      'panes': [
        {'machineId': 'm', 'agentId': 'a'},
      ],
      'clones': [
        _clone(_c1, 1).toJson(),
        _clone(_c1, 0).toJson(),
        {'machineId': 'm', 'creationId': _c2},
        {..._clone(_c2, 0).toJson(), 'repository': 'https://x/y'},
      ],
    })!;
    expect(tab.clones, [_clone(_c1, 1)]);
    expect(tab.toJson()['clones'], [_clone(_c1, 1).toJson()]);
    expect(_tab(['a']).toJson().containsKey('clones'), isFalse);
  });

  test('a tab lays its clones among its agents at their index', () {
    final tab = _tab(['a', 'b'], [_clone(_c2, 9), _clone(_c1, 1)]);
    expect(tab.tiles.map((t) => t.key), [
      const DeskPaneRef(machineId: 'm', agentId: 'a').key,
      _clone(_c1, 1).key,
      const DeskPaneRef(machineId: 'm', agentId: 'b').key,
      _clone(_c2, 9).key,
    ]);
  });

  test('clone.add once; clone.move; clone.remove, which a later move does '
      'not undo; a full tab takes no clone', () {
    var tabs = applyDeskOps(
      [
        _tab(['a']),
      ],
      [
        {'op': 'clone.add', 'tabId': 't', ..._clone(_c1, 1).toJson()},
        {'op': 'clone.add', 'tabId': 't', ..._clone(_c1, 0).toJson()},
      ],
    );
    expect(tabs.single.clones, [_clone(_c1, 1)]);
    final move = {
      'op': 'clone.move',
      'tabId': 't',
      'machineId': 'm',
      'creationId': _c1,
      'index': 0,
    };
    tabs = applyDeskOps(tabs, [move]);
    expect(tabs.single.clones, [_clone(_c1, 0)]);
    tabs = applyDeskOps(tabs, [
      {'op': 'clone.remove', 'tabId': 't', 'machineId': 'm', 'creationId': _c1},
      {'op': 'pane.add', 'tabId': 't', 'machineId': 'm', 'agentId': 'big'},
    ]);
    expect(tabs.single.clones, isEmpty);
    expect(tabs.single.panes.map((p) => p.agentId), ['a', 'big']);
    expect(applyDeskOps(tabs, [move]).single.clones, isEmpty);
    final full = _tab(
      [for (var i = 0; i < deskMaxPanes - 1; i++) 'a$i'],
      [_clone(_c1, 0)],
    );
    expect(
      applyDeskOps(
        [full],
        [
          {'op': 'clone.add', 'tabId': 't', ..._clone(_c2, 0).toJson()},
        ],
      ).single.clones,
      [_clone(_c1, 0)],
    );
  });
}
