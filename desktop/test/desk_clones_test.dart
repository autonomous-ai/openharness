// #5664: a start from a repository is a tile on the desk while it clones —
// the tab's `clones`, beside its panes — so every computer shows it.
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/desk_sync.dart';

final _c1 = 'c1'.padRight(32, '0');
final _c2 = 'c2'.padRight(32, '0');

DeskCloneRef _clone(String creationId, int index, {String machineId = 'm'}) =>
    DeskCloneRef(
      machineId: machineId,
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
  group('a tab on the wire', () {
    test('reads and writes its clones; one per start, malformed ones '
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
          'junk',
        ],
      })!;
      expect(tab.clones, [_clone(_c1, 1)]);
      expect(tab.toJson()['clones'], [_clone(_c1, 1).toJson()]);
      expect(_tab(['a']).toJson().containsKey('clones'), isFalse);
    });

    test('lays clones among the agents at their index', () {
      final tab = _tab(['a', 'b'], [_clone(_c2, 9), _clone(_c1, 1)]);
      expect(tab.tiles.map((t) => t.key), [
        DeskPaneRef(machineId: 'm', agentId: 'a').key,
        _clone(_c1, 1).key,
        DeskPaneRef(machineId: 'm', agentId: 'b').key,
        _clone(_c2, 9).key,
      ]);
    });
  });

  group('deskDiff', () {
    test('a clone placed is clone.add; a clone that leaves is '
        'clone.remove', () {
      expect(
        deskDiff(
          [
            _tab(['a']),
          ],
          [
            _tab(['a'], [_clone(_c1, 1)]),
          ],
        ),
        [
          {'op': 'clone.add', 'tabId': 't', ..._clone(_c1, 1).toJson()},
        ],
      );
      expect(
        deskDiff(
          [
            _tab(['a'], [_clone(_c1, 1)]),
          ],
          [
            _tab(['a']),
          ],
        ),
        [
          {
            'op': 'clone.remove',
            'tabId': 't',
            'machineId': 'm',
            'creationId': _c1,
          },
        ],
      );
    });

    test('its agent filling it is clone.remove, then pane.add at its '
        'place', () {
      expect(
        deskDiff(
          [
            _tab(['a', 'b'], [_clone(_c1, 1)]),
          ],
          [
            _tab(['a', 'big', 'b']),
          ],
        ),
        [
          {
            'op': 'clone.remove',
            'tabId': 't',
            'machineId': 'm',
            'creationId': _c1,
          },
          {
            'op': 'pane.add',
            'tabId': 't',
            'machineId': 'm',
            'agentId': 'big',
            'index': 1,
          },
        ],
      );
    });

    test('Retry and a move are said; the same clone in place is not', () {
      expect(
        deskDiff(
          [
            _tab(['a'], [_clone(_c1, 1)]),
          ],
          [
            _tab(['a'], [_clone(_c2, 1)]),
          ],
        ),
        [
          {
            'op': 'clone.remove',
            'tabId': 't',
            'machineId': 'm',
            'creationId': _c1,
          },
          {'op': 'clone.add', 'tabId': 't', ..._clone(_c2, 1).toJson()},
        ],
      );
      expect(
        deskDiff(
          [
            _tab(['a'], [_clone(_c1, 1)]),
          ],
          [
            _tab(['a'], [_clone(_c1, 0)]),
          ],
        ),
        [
          {
            'op': 'clone.move',
            'tabId': 't',
            'machineId': 'm',
            'creationId': _c1,
            'index': 0,
          },
        ],
      );
      expect(
        deskDiff(
          [
            _tab(['a'], [_clone(_c1, 1)]),
          ],
          [
            _tab(['a'], [_clone(_c1, 1)]),
          ],
        ),
        isEmpty,
      );
    });

    test('a clone moves only when the order of the tiles changes: an agent '
        'that left before it changes its number alone', () {
      expect(
        deskDiff(
          [
            _tab(['a'], [_clone(_c1, 1)]),
          ],
          [
            _tab([], [_clone(_c1, 0)]),
          ],
        ).map((op) => op['op']),
        ['pane.remove'],
      );
      expect(
        deskDiff(
          [
            _tab(['a'], [_clone(_c1, 1)]),
          ],
          [
            _tab(['new', 'a'], [_clone(_c1, 2)]),
          ],
        ).map((op) => op['op']),
        ['pane.add', 'clone.move'],
      );
    });

    test('a new tab with a clone creates it with its clone', () {
      final ops = deskDiff([], [
        _tab([], [_clone(_c1, 0)]),
      ]);
      expect(ops.map((op) => op['op']), ['tab.create', 'clone.add']);
    });
  });

  group('applyDeskOps, as the backend', () {
    test('adds a clone once, moves it, removes it; a move after that '
        'brings nothing back', () {
      var tabs = applyDeskOps(
        [
          _tab(['a']),
        ],
        [
          {'op': 'clone.add', 'tabId': 't', ..._clone(_c1, 1).toJson()},
          {'op': 'clone.add', 'tabId': 't', ..._clone(_c1, 1).toJson()},
        ],
      );
      expect(tabs.single.clones, [_clone(_c1, 1)]);
      tabs = applyDeskOps(tabs, [
        {'op': 'clone.add', 'tabId': 't', ..._clone(_c1, 0).toJson()},
      ]);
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
        {
          'op': 'clone.remove',
          'tabId': 't',
          'machineId': 'm',
          'creationId': _c1,
        },
        {'op': 'pane.add', 'tabId': 't', 'machineId': 'm', 'agentId': 'big'},
      ]);
      expect(tabs.single.clones, isEmpty);
      expect(tabs.single.panes.map((p) => p.agentId), ['a', 'big']);
      expect(applyDeskOps(tabs, [move]).single.clones, isEmpty);
    });

    test('a clone counts among the tab\'s $deskMaxPanes tiles', () {
      final full = _tab(
        [for (var i = 0; i < deskMaxPanes - 1; i++) 'a$i'],
        [_clone(_c1, 0)],
      );
      final tabs = applyDeskOps(
        [full],
        [
          {'op': 'clone.add', 'tabId': 't', ..._clone(_c2, 0).toJson()},
        ],
      );
      expect(tabs.single.clones, [_clone(_c1, 0)]);
    });
  });
}
