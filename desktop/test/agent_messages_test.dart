import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/agent_messages/agent_messages.dart';
import 'package:harness/agent_messages/agent_messages_view.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_session.dart';

import 'support/agent_messages_api.dart';

/// Agent Messages as the window keeps it (docs/design/2026-10-10-agent-messages.md):
/// whether the account has them, the traffic `messages_changed` reports, the
/// pane marks it leaves, and a tab's log merged from every daemon that holds
/// part of it. A tab has no flag here: whether agents may message is the
/// account's, in Settings ▸ Experimental (owner, 2026-10-12).
class _Backend {
  /// Each tab's old flag, which a backend still answers and nothing reads.
  Map<String, bool> tabs = {};

  /// The leader an older backend still names for every tab, which nothing
  /// reads (#5165).
  Map<String, String>? leader;
  int reads = 0;
  Object? readError;
  bool readNull = false;

  Future<Map<String, dynamic>?> read() async {
    reads++;
    if (readError case final error?) throw error;
    if (readNull) return null;
    return {
      'revision': 3,
      'machines': const [],
      'tabs': [
        for (final MapEntry(:key, :value) in tabs.entries)
          {
            'id': key,
            'name': key,
            'enabled': value,
            'panes': const [],
            'leader': ?leader,
          },
      ],
    };
  }
}

Map<String, dynamic> _sent({
  String tabId = 'tab',
  String id = 'm0000001',
  String to = 'api',
  String state = 'queued',
}) => {
  'tabId': tabId,
  'messageId': id,
  'at': 1,
  'from': {'machineId': 'studio', 'agentId': 'lead'},
  'to': [
    {'machineId': 'laptop', 'agentId': to, 'state': state},
  ],
};

Map<String, dynamic> _row(
  String id, {
  required int at,
  List<Map<String, Object?>> statuses = const [],
  String text = 'Review of 3f2a9c1\nthe cleanup leaves workers running',
}) => {
  'id': id,
  'tabId': 'tab',
  'from': {
    'machineId': 'studio',
    'agentId': 'lead',
    'name': 'lead',
    'engine': 'codex',
    'machine': 'studio',
  },
  'to': [
    {'machineId': 'laptop', 'agentId': 'api', 'name': 'api'},
  ],
  'text': text,
  'at': at,
  'statuses': statuses,
};

/// A key command's frame (`harness keys`): the leader pressed keys in one
/// teammate's pane, and the daemon recorded whether they went in.
Map<String, dynamic> _keys({
  String id = 'm0000101',
  String state = 'delivered',
  List<String> keys = const ['2', 'Enter'],
}) => {..._sent(id: id, state: state), 'keys': keys};

/// A key command as a daemon's `history` lists it: keys, no text.
Map<String, dynamic> _keysRow(
  String id, {
  required int at,
  String state = 'delivered',
}) => {
  ..._row(
    id,
    at: at,
    statuses: [
      {'machineId': 'laptop', 'agentId': 'api', 'state': state, 'at': at},
    ],
  ),
  'keys': ['2', 'Enter'],
}..remove('text');

/// A key command as one computer's `history` lists it, its status as that
/// computer recorded it.
Map<String, dynamic> _keysSaid(
  String state, {
  required int at,
  int commandAt = 0,
  String? reason,
}) => {
  ..._keysRow('m0000101', at: commandAt),
  'statuses': [
    {
      'machineId': 'laptop',
      'agentId': 'api',
      'state': state,
      'at': at,
      'reason': ?reason,
    },
  ],
};

const _unconfirmed =
    'API worker\'s computer did not answer: read it with harness show before '
    'pressing again';

void main() {
  late _Backend backend;
  final names = {'lead': 'Lead', 'api': 'API worker'};

  AgentMessagesController controller({
    AgentMessagesRequest? request,
    AgentNameOf? nameOf,
  }) => AgentMessagesController(
    read: backend.read,
    request: request ?? (_, _) async => throw StateError('offline'),
    nameOf: nameOf ?? (_, agentId) => names[agentId],
  );

  setUp(() {
    backend = _Backend();
  });

  group('whether the account has Agent Messages', () {
    test('an answer says so, whatever a tab\'s old flag says', () async {
      backend.tabs = {'on': true, 'off': false};
      final messages = controller();
      addTearDown(messages.dispose);
      expect(messages.loaded, isFalse, reason: 'unknown until read');
      var notified = 0;
      messages.addListener(() => notified++);
      await messages.refresh();
      expect(messages.loaded, isTrue);
      expect(notified, 1);
      await messages.refresh();
      expect(notified, 1, reason: 'the same answer again changes nothing');
    });

    test('a listing that names a leader notifies no one', () async {
      backend.tabs = {'tab': false};
      final messages = controller();
      addTearDown(messages.dispose);
      await messages.refresh();
      var notified = 0;
      messages.addListener(() => notified++);
      // An older backend, mid-rollout, still serves a tab's leader.
      backend.leader = {'machineId': 'studio', 'agentId': 'lead'};
      await messages.refresh();
      backend.leader = {'machineId': 'studio', 'agentId': 'api'};
      await messages.refresh();
      expect(notified, 0);
    });

    test('an older daemon or backend (404) offers nothing, for good', () async {
      final messages = controller();
      addTearDown(messages.dispose);
      backend.readNull = true;
      await messages.refresh();
      expect(messages.loaded, isFalse);
      backend.readNull = false;
      await messages.refresh();
      expect(messages.loaded, isTrue);
      // The daemon was replaced by one without Agent Messages.
      backend.readNull = true;
      var notified = 0;
      messages.addListener(() => notified++);
      await messages.refresh();
      expect(messages.loaded, isFalse);
      expect(notified, 1);
    });

    test('a failure before any answer stays unanswered', () async {
      final messages = controller();
      addTearDown(messages.dispose);
      backend.readError = StateError('daemon down');
      await messages.refresh();
      expect(messages.loaded, isFalse);
    });

    test('a failed read keeps what was known', () async {
      final messages = controller();
      addTearDown(messages.dispose);
      await messages.refresh();
      backend.readError = StateError('one dropped request');
      await messages.refresh();
      expect(messages.loaded, isTrue);
    });

    test('signing out forgets the account', () async {
      final messages = controller();
      addTearDown(messages.dispose);
      await messages.refresh();
      messages.handleEvent(_sent());
      messages.reset();
      expect(messages.trafficFor('tab'), 0);
      expect(messages.markFor('studio', 'lead'), isNull);
      expect(messages.loaded, isFalse);
    });
  });

  group('traffic', () {
    test('a message counts as traffic, so an open log reads again', () {
      fakeAsync((async) {
        final messages = controller();
        unawaited(messages.refresh());
        async.flushMicrotasks();
        var notified = 0;
        messages.addListener(() => notified++);
        messages.handleEvent(_sent());
        expect(messages.trafficFor('tab'), 1);
        expect(notified, 1, reason: 'an open log reads again');
        messages.handleEvent(_sent(state: 'delivered'));
        expect(messages.trafficFor('tab'), 2);
        messages.dispose();
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('marks the sender and each recipient once per message', () {
      fakeAsync((async) {
        final messages = controller();
        messages.handleEvent(_sent());
        expect(messages.markFor('studio', 'lead')?.label, '→ API worker');
        expect(messages.markFor('laptop', 'api')?.label, '← Lead');
        expect(messages.markFor('studio', 'lead')?.warning, isFalse);
        // The next status of the same message is not a new message.
        messages.seen('laptop', 'api');
        messages.handleEvent(_sent(state: 'delivered'));
        expect(messages.markFor('laptop', 'api'), isNull);
        async.elapse(const Duration(seconds: 5));
        expect(messages.markFor('studio', 'lead'), isNull);
        messages.handleEvent(_sent(id: 'm0000002', to: 'web'));
        expect(
          messages.markFor('studio', 'lead')?.label,
          '→ web',
          reason: 'an unknown name falls back to the start of its id',
        );
        messages.dispose();
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('focusing a pane clears its mark', () {
      fakeAsync((async) {
        final messages = controller();
        messages.handleEvent(_sent());
        var notified = 0;
        messages.addListener(() => notified++);
        messages.seen('studio', 'lead');
        expect(messages.markFor('studio', 'lead'), isNull);
        expect(messages.markFor('laptop', 'api'), isNotNull);
        expect(notified, 1);
        messages.seen('studio', 'lead');
        expect(notified, 1);
        messages.dispose();
      });
    });

    test('a sender stopped by the rate limit is the one alert', () {
      fakeAsync((async) {
        final messages = controller();
        messages.handleEvent({
          'limited': {'machineId': 'studio', 'agentId': 'lead'},
        });
        final mark = messages.markFor('studio', 'lead')!;
        expect(mark.warning, isTrue);
        expect(mark.label, '→ rate limited');
        expect(messages.trafficFor('tab'), 0);
        messages.dispose();
      });
    });

    test('a key command marks only its teammate\'s pane, for five seconds', () {
      fakeAsync((async) {
        final messages = controller();
        messages.handleEvent(_keys());
        expect(messages.trafficFor('tab'), 1);
        expect(messages.markFor('studio', 'lead'), isNull);
        final mark = messages.markFor('laptop', 'api')!;
        expect(
          mark.label,
          'Lead',
          reason: 'the keyboard is an icon, never text',
        );
        expect(mark.tooltip, 'Keys from Lead: 2 Enter');
        expect(mark.warning, isFalse);
        async.elapse(const Duration(seconds: 4));
        expect(messages.markFor('laptop', 'api'), isNotNull);
        async.elapse(const Duration(seconds: 1));
        expect(messages.markFor('laptop', 'api'), isNull);
        messages.dispose();
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('a refused key command marks nothing', () {
      fakeAsync((async) {
        final messages = controller();
        messages.handleEvent(_keys(state: 'failed'));
        expect(messages.trafficFor('tab'), 1, reason: 'an open log reads');
        expect(messages.markFor('studio', 'lead'), isNull);
        expect(messages.markFor('laptop', 'api'), isNull);
        messages.dispose();
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('frames without a tab or parties change nothing', () {
      final messages = controller();
      addTearDown(messages.dispose);
      messages.handleEvent({'messageId': 'm0000001'});
      messages.handleEvent({'tabId': '', 'messageId': 'm0000001'});
      messages.handleEvent({'limited': 'nobody'});
      expect(messages.trafficFor(''), 0);
      messages.handleEvent({'tabId': 'tab', 'messageId': 'm0000003'});
      expect(messages.trafficFor('tab'), 1);
      expect(messages.markFor('studio', 'lead'), isNull);
    });
  });

  group('the log', () {
    test('merges every daemon by message id, oldest first', () async {
      final asked = <(String, Map<String, dynamic>)>[];
      final messages = controller(
        request: (machineId, payload) async {
          asked.add((machineId, payload));
          return switch (machineId) {
            // The sender's daemon still says queued for the remote recipient.
            'studio' => {
              'messages': [
                _row(
                  'm0000002',
                  at: 2000,
                  statuses: [
                    {
                      'machineId': 'laptop',
                      'agentId': 'api',
                      'state': 'queued',
                      'at': 2000,
                    },
                  ],
                ),
                _row('m0000001', at: 1000),
              ],
            },
            // The recipient's daemon delivered it.
            'laptop' => {
              'messages': [
                _row(
                  'm0000002',
                  at: 2000,
                  statuses: [
                    {
                      'machineId': 'laptop',
                      'agentId': 'api',
                      'state': 'delivered',
                      'via': 'hook',
                      'at': 2500,
                    },
                  ],
                ),
                {..._row('m0000009', at: 9), 'tabId': 'another'},
                'not a message',
              ],
            },
            _ => throw StateError('offline'),
          };
        },
      );
      addTearDown(messages.dispose);
      final log = await messages.history('tab', [
        'studio',
        'laptop',
        'laptop',
        'gone',
      ]);
      expect(log.reached, isTrue);
      expect(asked, hasLength(3));
      expect(asked.first.$2, {'action': 'history', 'tabId': 'tab'});
      expect(log.messages.map((m) => m.id), ['m0000001', 'm0000002']);
      final merged = log.messages.last;
      expect(merged.stateOf(merged.to.single), AgentMessageState.delivered);
      expect(merged.statusOf(merged.to.single)?.via, 'hook');
      expect(merged.firstLine, 'Review of 3f2a9c1');
      expect(
        log.messages.first.stateOf(log.messages.first.to.single),
        AgentMessageState.queued,
      );
    });

    test('no daemon answering is not an empty log', () async {
      final messages = controller(
        request: (_, _) async => {'error': 'UNKNOWN_ACTION'},
      );
      addTearDown(messages.dispose);
      final unreachable = await messages.history('tab', ['studio']);
      expect(unreachable.reached, isFalse);
      expect(unreachable.messages, isEmpty);
      final empty = await controller(request: (_, _) async => {'messages': []})
          .history('tab', ['studio']);
      expect(empty.reached, isTrue);
      expect(empty.complete, isTrue);
    });

    test(
      'a member machine that did not answer leaves the log incomplete',
      () async {
        final messages = controller(
          request: (machineId, _) async => machineId == 'studio'
              ? {
                  'messages': [_row('m0000001', at: 1)],
                }
              : throw StateError('offline'),
        );
        addTearDown(messages.dispose);
        final partial = await messages.history(
          'tab',
          ['studio', 'laptop'],
          expected: {'studio', 'laptop'},
        );
        expect(partial.reached, isTrue);
        expect(partial.complete, isFalse);
        final unasked = await messages.history(
          'tab',
          ['studio'],
          expected: {'studio', 'gone-offline'},
        );
        expect(unasked.complete, isFalse, reason: 'offline, so never asked');
        final whole = await messages.history(
          'tab',
          ['studio'],
          expected: {'studio'},
        );
        expect(whole.complete, isTrue);
      },
    );

    test('a log\'s key entry reads keys: 2 Enter; a row with neither text '
        'nor keys is skipped', () async {
      final messages = controller(
        request: (_, _) async => {
          'messages': [
            _keysRow('m0000101', at: 1000),
            _row('m0000102', at: 2000)..remove('text'),
            {..._keysRow('m0000103', at: 3000), 'keys': <String>[]},
            {
              ..._keysRow('m0000104', at: 4000),
              'keys': List.filled(17, 'Down'),
            },
            {
              ..._keysRow('m0000105', at: 5000),
              'keys': ['Enter', 2],
            },
            _row('m0000106', at: 6000),
          ],
        },
      );
      addTearDown(messages.dispose);
      final log = await messages.history('tab', ['laptop']);
      expect(log.messages.map((m) => m.id), ['m0000101', 'm0000106']);
      final keys = log.messages.first;
      expect(keys.isKeys, isTrue);
      expect(keys.keys, ['2', 'Enter']);
      expect(keys.text, 'keys: 2 Enter');
      expect(keys.firstLine, 'keys: 2 Enter');
      expect(keys.stateOf(keys.to.single), AgentMessageState.delivered);
      final message = log.messages.last;
      expect(message.isKeys, isFalse);
      expect(message.keys, isEmpty);
      // Another daemon's word on the same command keeps it a key command.
      final merged = keys.merge(keys);
      expect(merged.isKeys, isTrue);
      expect(merged.keys, ['2', 'Enter']);
    });

    test('the teammate\'s computer has the last word on its keys: its '
        'delivered beats the leader\'s later timeout', () async {
      for (final order in [
        ['studio', 'laptop'],
        ['laptop', 'studio'],
      ]) {
        final messages = controller(
          request: (machineId, _) async => {
            'messages': [
              machineId == 'laptop'
                  ? _keysSaid('delivered', at: 1000)
                  : _keysSaid('failed', at: 16000, reason: _unconfirmed),
            ],
          },
        );
        addTearDown(messages.dispose);
        final log = await messages.history('tab', order);
        final keys = log.messages.single;
        expect(
          keys.stateOf(keys.to.single),
          AgentMessageState.delivered,
          reason: 'asked in the order $order',
        );
        expect(agentMessageStateLabel(keys, (p) => p.name).text, 'sent');
        expect(agentMessageStateLabel(keys, (p) => p.name).reasons, isNull);
      }
    });

    test('a later final state wins, and failed says why', () {
      AgentMessage message(String state, int at, {String? reason}) =>
          AgentMessage.fromJson(
            _row(
              'm0000001',
              at: 1,
              statuses: [
                {
                  'machineId': 'laptop',
                  'agentId': 'api',
                  'state': state,
                  'at': at,
                  'reason': ?reason,
                },
              ],
            ),
          )!;
      final failed = message('failed', 5, reason: 'left the tab');
      final queued = message('queued', 9);
      final merged = queued.merge(failed);
      expect(merged.stateOf(merged.to.single), AgentMessageState.failed);
      expect(merged.statusOf(merged.to.single)?.reason, 'left the tab');
      expect(
        failed.merge(message('delivered', 7)).stateOf(failed.to.single),
        AgentMessageState.delivered,
      );
    });
  });

  group('a message\'s file', () {
    const file = {'name': 'build.zip', 'size': 19293798, 'sha256': 'ab12'};

    test('a log row reads its file\'s name and size', () {
      final message = AgentMessage.fromJson({
        ..._row('m0000001', at: 1),
        'file': file,
      })!;
      expect(message.file?.name, 'build.zip');
      expect(message.file?.size, 19293798);
      expect(AgentMessage.fromJson(_row('m0000002', at: 1))!.file, isNull);
    });

    test('a malformed file is dropped and the message kept', () {
      for (final bad in <Object?>[
        'build.zip',
        <String, Object?>{'size': 3},
        <String, Object?>{'name': '', 'size': 3},
        <String, Object?>{'name': 'build.zip'},
        <String, Object?>{'name': 'build.zip', 'size': -1},
        <String, Object?>{'name': 'build.zip', 'size': 1.5},
        <String, Object?>{'name': 'build.zip', 'size': '3'},
      ]) {
        final message = AgentMessage.fromJson({
          ..._row('m0000001', at: 1),
          'file': bad,
        });
        expect(message, isNotNull, reason: 'file $bad');
        expect(message!.file, isNull, reason: 'file $bad');
      }
    });

    test('another daemon\'s word on the message keeps its file', () {
      final withFile = AgentMessage.fromJson({
        ..._row('m0000001', at: 1),
        'file': file,
      })!;
      final without = AgentMessage.fromJson(_row('m0000001', at: 1))!;
      expect(without.merge(withFile).file?.name, 'build.zip');
      expect(withFile.merge(without).file?.size, 19293798);
    });

    test('a file reads as its name and size', () {
      expect(
        agentMessageFileText(
          const AgentMessageFile(name: 'notes.txt', size: 300),
        ),
        'notes.txt · 300 B',
      );
      expect(
        agentMessageFileText(
          const AgentMessageFile(name: 'build.zip', size: 19293798),
        ),
        'build.zip · 18.4 MB',
      );
    });
  });

  group('between tabs', () {
    // An entry between two tabs is logged under each end's tabs, and each copy
    // names the other end's tabs (`otherTabs`); a frame names every tab the
    // entry is under here (`tabIds`).
    AgentMessage? read(Object? otherTabs) => AgentMessage.fromJson({
      ..._row('m0000001', at: 1),
      'otherTabs': otherTabs,
    });

    test('reads a row\'s other tabs, and keeps a row whose other tabs do not '
        'read', () {
      final from = read({
        'way': 'from',
        'tabIds': ['t-app'],
      })!.otherTabs!;
      expect(from.to, isFalse);
      expect(from.tabIds, ['t-app']);
      final to = read({
        'way': 'to',
        'tabIds': ['t-web', 't-ops'],
      })!.otherTabs!;
      expect(to.to, isTrue);
      expect(to.tabIds, ['t-web', 't-ops']);
      expect(AgentMessage.fromJson(_row('m0000001', at: 1))!.otherTabs, isNull);
      for (final bad in <Object?>[
        null,
        'from app',
        <String, Object?>{
          'way': 'up',
          'tabIds': ['t-app'],
        },
        <String, Object?>{'way': 'to'},
        <String, Object?>{'way': 'to', 'tabIds': <String>[]},
        <String, Object?>{'way': 'to', 'tabIds': 't-app'},
        <String, Object?>{
          'way': 'to',
          'tabIds': ['t-app', 3],
        },
        <String, Object?>{
          'way': 'to',
          'tabIds': [''],
        },
        // A log entry marks at most 8 tabs.
        <String, Object?>{
          'way': 'to',
          'tabIds': [for (var i = 0; i < 9; i++) 't-$i'],
        },
      ]) {
        final message = read(bad);
        expect(message, isNotNull, reason: 'otherTabs $bad');
        expect(message!.otherTabs, isNull, reason: 'otherTabs $bad');
      }
    });

    test('merge keeps the other tabs', () {
      final marked = read({
        'way': 'from',
        'tabIds': ['t-app'],
      })!;
      final plain = AgentMessage.fromJson(_row('m0000001', at: 1))!;
      expect(plain.merge(marked).otherTabs?.tabIds, ['t-app']);
      expect(marked.merge(plain).otherTabs?.tabIds, ['t-app']);
      expect(marked.merge(plain).otherTabs?.to, isFalse);
    });

    test('a frame with tabIds counts traffic in each tab', () {
      fakeAsync((async) {
        final messages = AgentMessagesController(
          read: backend.read,
          request: (_, _) async => throw StateError('offline'),
          nameOf: (_, agentId) => names[agentId],
          deskTabOf: (tabId) => tabId == 'shared' ? 'desk-shared' : tabId,
        );
        messages.handleEvent({
          ..._sent(tabId: 't-web'),
          'tabIds': ['t-web', 't-app', 'shared'],
        });
        expect(messages.trafficFor('t-web'), 1, reason: 'counted once');
        expect(messages.trafficFor('t-app'), 1);
        expect(messages.trafficFor('desk-shared'), 1);
        expect(messages.trafficFor('shared'), 0);
        // A frame whose tabIds do not read counts its tab alone.
        messages.handleEvent({
          ..._sent(tabId: 't-web', state: 'delivered'),
          'tabIds': 't-app',
        });
        expect(messages.trafficFor('t-web'), 2);
        expect(messages.trafficFor('t-app'), 1);
        messages.handleEvent({
          ..._sent(tabId: 't-web', state: 'delivered'),
          'tabIds': ['t-app', 7, ''],
        });
        expect(messages.trafficFor('t-web'), 3);
        expect(messages.trafficFor('t-app'), 2);
        messages.dispose();
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('names the other tab by the tab strip\'s label', () {
      final messages = AgentMessagesController(
        read: backend.read,
        request: (_, _) async => throw StateError('offline'),
        nameOf: (_, agentId) => names[agentId],
        deskTabOf: (tabId) => tabId == 'shared' ? 't-ops' : tabId,
        tabNames: () => const {
          't-app': 'app',
          't-web': 'web',
          't-ops': 'ops',
          't-blank': ' ',
        },
      );
      addTearDown(messages.dispose);
      String? label(Object? otherTabs) =>
          messages.otherTabsLabel(read(otherTabs)!, messages.tabNames());
      expect(
        label({
          'way': 'from',
          'tabIds': ['t-app'],
        }),
        'from app',
      );
      expect(
        label({
          'way': 'to',
          'tabIds': ['t-web', 'shared'],
        }),
        'to web, ops',
        reason: 'a shared tab is named by its desk tab',
      );
      expect(
        label({
          'way': 'to',
          'tabIds': ['t-gone'],
        }),
        'to another tab',
      );
      expect(
        label({
          'way': 'from',
          'tabIds': ['t-blank', 't-gone'],
        }),
        'from another tab',
        reason: 'tabs this window cannot name are said once',
      );
      expect(label(null), isNull);
      // A controller told no names names every tab so.
      final unnamed = controller();
      addTearDown(unnamed.dispose);
      expect(
        unnamed.otherTabsLabel(
          read({
            'way': 'from',
            'tabIds': ['t-app'],
          })!,
          unnamed.tabNames(),
        ),
        'from another tab',
      );
    });

    // The leader (2026-12-10): Desktop keeps the app's own names; the
    // service's `Name-xxxx` is for agents.
    test('names a party the app lists by the app\'s name, not the message\'s '
        'Name-xxxx', () {
      final messages = controller(
        nameOf: (_, agentId) => agentId == 'lead' ? 'lead' : null,
      );
      addTearDown(messages.dispose);
      final message = AgentMessage.fromJson({
        ..._row('m0000001', at: 1),
        'from': {'machineId': 'studio', 'agentId': 'lead', 'name': 'lead-1a2b'},
        'to': [
          {'machineId': 'laptop', 'agentId': 'api', 'name': 'api-9f3c'},
        ],
      })!;
      expect(messages.nameOfParty(message.from), 'lead');
      expect(
        messages.nameOfParty(message.to.single),
        'api-9f3c',
        reason: 'a harness the app does not list keeps the daemon\'s name',
      );
    });

    test('marks the pane keys went into with the app\'s name', () {
      fakeAsync((async) {
        final messages = controller(
          nameOf: (_, agentId) => agentId == 'lead' ? 'lead' : null,
        );
        messages.handleEvent({
          ..._keys(),
          'from': {
            'machineId': 'studio',
            'agentId': 'lead',
            'name': 'lead-1a2b',
          },
        });
        final mark = messages.markFor('laptop', 'api')!;
        expect(mark.label, 'lead');
        expect(mark.icon, isNotNull, reason: 'the keyboard');
        expect(mark.tooltip, 'Keys from lead: 2 Enter');
        messages.dispose();
        expect(async.pendingTimers, isEmpty);
      });
    });
  });

  group('other machines', () {
    // A daemon tells `messages_changed` only to its own computer's windows:
    // traffic between harnesses elsewhere is read from their logs.
    final now = DateTime(2026, 10, 10, 12);
    Map<String, dynamic> recent(String id, {required Duration ago}) =>
        _row(id, at: now.subtract(ago).millisecondsSinceEpoch);

    test('a message that just moved is traffic and marks its panes', () async {
      final asked = <(String, Map<String, dynamic>)>[];
      final messages = AgentMessagesController(
        read: backend.read,
        request: (machineId, payload) async {
          asked.add((machineId, payload));
          return {
            'messages': [
              recent('m0000001', ago: const Duration(minutes: 5)),
              // Within a round of the remote watch's: still news when a
              // round first sees it.
              recent('m0000002', ago: const Duration(seconds: 30)),
            ],
          };
        },
        nameOf: (_, agentId) => names[agentId],
        now: () => now,
      );
      addTearDown(messages.dispose);
      await messages.pollRemote([
        (tabId: 'tab', machineIds: ['laptop']),
      ]);
      expect(asked.single.$1, 'laptop');
      expect(asked.single.$2, {
        'action': 'history',
        'tabId': 'tab',
        'limit': 20,
      });
      expect(messages.trafficFor('tab'), 1);
      expect(messages.markFor('studio', 'lead')?.label, '→ API worker');
      expect(messages.markFor('laptop', 'api')?.label, '← Lead');
      // Already seen: the next round changes nothing, and neither does the
      // same message's own frame.
      messages.seen('studio', 'lead');
      await messages.pollRemote([
        (tabId: 'tab', machineIds: ['laptop']),
      ]);
      expect(messages.trafficFor('tab'), 1);
      expect(messages.markFor('studio', 'lead'), isNull);
      messages.handleEvent(_sent(id: 'm0000002', state: 'delivered'));
      expect(messages.markFor('studio', 'lead'), isNull);
    });

    test('a message under two tabs is traffic in both', () async {
      // Logged under each end's tab: `app`'s copy names `web`, and the other
      // way round. Whichever tab a round reads first, both logs read again.
      Map<String, dynamic> copy(String tabId, String way, String other) => {
        ...recent('m0000004', ago: const Duration(seconds: 5)),
        'tabId': tabId,
        'otherTabs': {
          'way': way,
          'tabIds': [other],
        },
      };
      final messages = AgentMessagesController(
        read: backend.read,
        request: (_, payload) async => {
          'messages': [
            if (payload['tabId'] == 'app') copy('app', 'to', 'web'),
            if (payload['tabId'] == 'web') copy('web', 'from', 'app'),
          ],
        },
        nameOf: (_, _) => null,
        now: () => now,
      );
      addTearDown(messages.dispose);
      await messages.pollRemote([
        (tabId: 'app', machineIds: ['laptop']),
        (tabId: 'web', machineIds: ['laptop']),
      ]);
      expect(messages.trafficFor('app'), 1);
      expect(messages.trafficFor('web'), 1);
    });

    test('a message from a harness in two tabs is traffic in each of them, '
        'once', () async {
      // The sender is in `app` and `ops`, each copy naming the recipient's
      // `web` alone: neither names the sender's other tab.
      Map<String, dynamic> copy(String tabId, String way, String other) => {
        ...recent('m0000005', ago: const Duration(seconds: 5)),
        'tabId': tabId,
        'otherTabs': {
          'way': way,
          'tabIds': [other],
        },
      };
      final messages = AgentMessagesController(
        read: backend.read,
        request: (_, payload) async => {
          'messages': [
            if (payload['tabId'] == 'app') copy('app', 'to', 'web'),
            if (payload['tabId'] == 'ops') copy('ops', 'to', 'web'),
            if (payload['tabId'] == 'web') copy('web', 'from', 'app'),
          ],
        },
        nameOf: (_, _) => null,
        now: () => now,
      );
      addTearDown(messages.dispose);
      final tabs = <AgentMessagesRemoteTab>[
        (tabId: 'app', machineIds: ['laptop']),
        (tabId: 'ops', machineIds: ['laptop']),
        (tabId: 'web', machineIds: ['laptop']),
      ];
      await messages.pollRemote(tabs);
      await messages.pollRemote(tabs);
      expect(
        [
          for (final tab in ['app', 'ops', 'web']) messages.trafficFor(tab),
        ],
        [1, 1, 1],
      );
    });

    test('a message whose frame came here is no traffic again when its tab is '
        'read from another computer', () async {
      final messages = AgentMessagesController(
        read: backend.read,
        request: (_, _) async => {
          'messages': [
            {
              ...recent('m0000002', ago: const Duration(seconds: 5)),
              'tabId': 'tab',
            },
          ],
        },
        nameOf: (_, _) => null,
        now: () => now,
      );
      addTearDown(messages.dispose);
      messages.handleEvent(_sent(id: 'm0000002', state: 'delivered'));
      final framed = messages.trafficFor('tab');
      await messages.pollRemote([
        (tabId: 'tab', machineIds: ['laptop']),
      ]);
      expect(messages.trafficFor('tab'), framed);
    });

    test('older messages are remembered, not announced', () async {
      final messages = AgentMessagesController(
        read: backend.read,
        request: (_, _) async => {
          'messages': [recent('m0000003', ago: const Duration(minutes: 2))],
        },
        nameOf: (_, _) => null,
        now: () => now,
      );
      addTearDown(messages.dispose);
      await messages.pollRemote([
        (tabId: 'tab', machineIds: ['laptop']),
      ]);
      expect(messages.trafficFor('tab'), 0);
      expect(messages.markFor('studio', 'lead'), isNull);
      messages.handleEvent(_sent(id: 'm0000003', state: 'delivered'));
      expect(
        messages.markFor('studio', 'lead'),
        isNull,
        reason: 'its marks were due when it moved, not now',
      );
    });

    test('another machine\'s recent key entry marks the pane as its frame '
        'would', () async {
      int ago(int seconds) =>
          now.subtract(Duration(seconds: seconds)).millisecondsSinceEpoch;
      final messages = AgentMessagesController(
        read: backend.read,
        request: (_, _) async => {
          'messages': [
            _keysRow('m0000101', at: ago(10)),
            {
              ..._keysRow('m0000102', at: ago(5), state: 'failed'),
              'to': [
                {'machineId': 'laptop', 'agentId': 'web', 'name': 'web'},
              ],
            },
          ],
        },
        nameOf: (_, agentId) => names[agentId],
        now: () => now,
      );
      addTearDown(messages.dispose);
      await messages.pollRemote([
        (tabId: 'tab', machineIds: ['laptop']),
      ]);
      expect(messages.trafficFor('tab'), 1);
      expect(messages.markFor('studio', 'lead'), isNull);
      expect(messages.markFor('laptop', 'api')?.label, 'Lead');
      expect(
        messages.markFor('laptop', 'api')?.tooltip,
        'Keys from Lead: 2 Enter',
      );
      expect(
        messages.markFor('laptop', 'web'),
        isNull,
        reason: 'a refused key command marks nothing',
      );
    });

    test('the leader\'s timeout first, then the teammate\'s delivered: the '
        'pane shows the keys', () async {
      final commandAt = now
          .subtract(const Duration(seconds: 16))
          .millisecondsSinceEpoch;
      final messages = AgentMessagesController(
        read: backend.read,
        request: (_, _) async => {
          'messages': [
            _keysSaid('delivered', at: commandAt + 1000, commandAt: commandAt),
          ],
        },
        nameOf: (_, agentId) => names[agentId],
        now: () => now,
      );
      addTearDown(messages.dispose);
      // This computer's daemon (the leader's) gave up waiting for an answer.
      messages.handleEvent({
        ..._keys(state: 'failed'),
        'to': [
          {
            'machineId': 'laptop',
            'agentId': 'api',
            'state': 'failed',
            'reason': _unconfirmed,
          },
        ],
      });
      expect(messages.markFor('laptop', 'api'), isNull);
      await messages.pollRemote([
        (tabId: 'tab', machineIds: ['laptop']),
      ]);
      expect(messages.markFor('laptop', 'api')?.label, 'Lead');
      // A third word on the same command marks it no second time.
      messages.seen('laptop', 'api');
      await messages.pollRemote([
        (tabId: 'tab', machineIds: ['laptop']),
      ]);
      messages.handleEvent(_keys());
      expect(messages.markFor('laptop', 'api'), isNull);
    });

    test('one request at a time per machine', () async {
      final answer = Completer<Map<String, dynamic>>();
      final asked = <String>[];
      final messages = AgentMessagesController(
        read: backend.read,
        request: (machineId, payload) {
          asked.add('$machineId/${payload['tabId']}');
          return machineId == 'laptop'
              ? answer.future
              : Future.value({'messages': const []});
        },
        nameOf: (_, _) => null,
        now: () => now,
      );
      addTearDown(messages.dispose);
      final tabs = <AgentMessagesRemoteTab>[
        (tabId: 'one', machineIds: ['laptop', 'mini']),
        (tabId: 'two', machineIds: ['laptop']),
      ];
      final first = messages.pollRemote(tabs);
      await pumpEventQueue();
      final second = messages.pollRemote(tabs);
      await pumpEventQueue();
      expect(asked, ['laptop/one', 'mini/one', 'mini/one']);
      answer.complete({'messages': const []});
      await Future.wait([first, second]);
      expect(asked, ['laptop/one', 'mini/one', 'mini/one', 'laptop/two']);
    });

    test('a watch asks while the window is in front, every 15 seconds', () {
      fakeAsync((async) {
        final foreground = ValueNotifier(false);
        var rounds = 0;
        final messages = AgentMessagesController(
          read: backend.read,
          request: (_, _) async {
            rounds++;
            return {'messages': const []};
          },
          nameOf: (_, _) => null,
          now: () => now,
        );
        var tabs = <AgentMessagesRemoteTab>[
          (tabId: 'tab', machineIds: ['laptop']),
        ];
        final watch = AgentMessagesRemoteWatch(
          controller: messages,
          foreground: foreground,
          tabs: () => tabs,
        )..start();
        async.flushMicrotasks();
        expect(rounds, 0, reason: 'a background window asks nothing');
        foreground.value = true;
        async.flushMicrotasks();
        expect(rounds, 1, reason: 'once on coming to the front');
        async.elapse(const Duration(seconds: 15));
        expect(rounds, 2);
        async.elapse(const Duration(seconds: 15));
        expect(rounds, 3);
        tabs = [];
        async.elapse(const Duration(seconds: 15));
        expect(rounds, 3, reason: 'no tab has remote harnesses to message');
        tabs = [
          (tabId: 'tab', machineIds: ['laptop']),
        ];
        foreground.value = false;
        async.elapse(const Duration(minutes: 1));
        expect(rounds, 3);
        expect(async.pendingTimers, isEmpty);
        watch.dispose();
        messages.dispose();
        foreground.dispose();
      });
    });
  });

  group('the app', () {
    late AppNotifier app;

    setUp(() {
      app = AppNotifier(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
      );
      const machine = Machine(
        machineId: 'studio',
        authMode: MachineAuthMode.remote,
        name: 'Studio',
      );
      app.machines = [machine];
      app.machineStates['studio'] = MachineState(machine)
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..agents = [
          const Agent(id: 'lead', name: 'Lead', terminalAvailable: true),
          const Agent(id: 'api', name: 'API worker', terminalAvailable: true),
        ];
    });
    tearDown(() => app.dispose());

    test(
      'messages_changed reaches Agent Messages, never turn activity',
      () async {
        await app.handleEventForTest('studio', {
          'type': 'messages_changed',
          'payload': {
            'tabId': app.activeSwarmId,
            'messageId': 'm0000001',
            'at': 1,
            'from': {'machineId': 'studio', 'agentId': 'lead'},
            'to': [
              {'machineId': 'studio', 'agentId': 'api', 'state': 'queued'},
            ],
          },
        });
        expect(app.agentMessages.trafficFor(app.activeSwarmId), 1);
        expect(
          app.agentMessages.markFor('studio', 'lead')?.label,
          '→ API worker',
        );
        expect(app.agentMessages.markFor('studio', 'api')?.label, '← Lead');
        final state = app.machineStates['studio']!;
        expect(state.unknownActivityAgentIds, isEmpty);
        expect(state.processingAgentIds, isEmpty);
        app.agentMessages.reset();
      },
    );

    test('Agent Messages is asked about once the desk is joined, and '
        'forgotten on sign-out', () async {
      final api = await joinAgentMessagesDesk(app);
      expect(api.reads, 1);
      expect(app.agentMessages.loaded, isTrue);
      app.expireSessionForTest('Signed out');
      expect(app.agentMessages.loaded, isFalse);
    });

    test('desk_changed reads the Agent Messages listing no more', () async {
      final api = await joinAgentMessagesDesk(app);
      expect(api.reads, 1);
      await app.handleEventForTest('studio', {
        'type': 'desk_changed',
        'payload': {'revision': 0},
      });
      await pumpEventQueue();
      expect(api.reads, 1);
    });

    test('only desk tabs, once answered, have Agent Messages', () async {
      final desk = app.activeSwarmId;
      expect(
        app.agentMessagesOffered(desk),
        isFalse,
        reason: 'before the desk',
      );
      final api = await joinAgentMessagesDesk(app);
      final joined = app.activeSwarmId;
      expect(app.agentMessagesOffered(joined), isTrue);
      app.openStore();
      expect(app.activeSwarm.isStore, isTrue);
      expect(app.agentMessagesOffered(app.activeSwarmId), isFalse);
      app.newSwarm(draft: true, newTabPage: true);
      expect(app.isDraftSwarm(app.activeSwarmId), isTrue);
      expect(app.agentMessagesOffered(app.activeSwarmId), isFalse);
      api.unsupported = true;
      await app.agentMessages.refresh();
      expect(
        app.agentMessagesOffered(joined),
        isFalse,
        reason: 'an older CLI or backend',
      );
    });

    test('a desk tab with two harnesses polls those on other machines, '
        'with no flag to turn on', () async {
      const laptop = Machine(
        machineId: 'laptop',
        authMode: MachineAuthMode.remote,
        name: 'Laptop',
      );
      app.machineStates['laptop'] = MachineState(laptop)
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..agents = [
          const Agent(id: 'web', name: 'Web', terminalAvailable: true),
        ];
      await joinAgentMessagesDesk(app);
      void adopt(String machineId, String agentId) => app.adoptSessionForTest(
        TerminalSession(
          machineId: machineId,
          agentId: agentId,
          agentName: agentId,
          engineId: 'codex',
          send: (_, _) async => true,
          sendBinary: (_) async => true,
        ),
      );
      final tab = app.activeSwarmId;
      adopt('studio', 'lead');
      expect(
        app.agentMessagesRemoteTabs(),
        isEmpty,
        reason: 'one harness has nobody to message',
      );
      adopt('laptop', 'web');
      final remote = app.agentMessagesRemoteTabs().single;
      expect(remote.tabId, tab);
      // No daemon of this computer in this fixture: every machine is remote.
      expect(remote.machineIds, ['studio', 'laptop']);
      app.machineStates['laptop']!.connectionStatus =
          ConnectionStatus.disconnected;
      expect(app.agentMessagesRemoteTabs().single.machineIds, ['studio']);
    });

    test('a harness alone in its tab is polled once the account has another '
        'in a tab', () async {
      const laptop = Machine(
        machineId: 'laptop',
        authMode: MachineAuthMode.remote,
        name: 'Laptop',
      );
      app.machineStates['laptop'] = MachineState(laptop)
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..agents = [
          const Agent(id: 'web', name: 'Web', terminalAvailable: true),
        ];
      await joinAgentMessagesDesk(app);
      void adopt(String machineId, String agentId) => app.adoptSessionForTest(
        TerminalSession(
          machineId: machineId,
          agentId: agentId,
          agentName: agentId,
          engineId: 'codex',
          send: (_, _) async => true,
          sendBinary: (_) async => true,
        ),
      );
      final app1 = app.activeSwarmId;
      adopt('studio', 'lead');
      expect(
        app.agentMessagesRemoteTabs(),
        isEmpty,
        reason: 'the account\'s one harness has nobody to message',
      );
      app.newSwarm();
      final web = app.activeSwarmId;
      expect(web, isNot(app1));
      adopt('laptop', 'web');
      // Each alone in its tab, yet each may hear from the other.
      expect(
        [
          for (final tab in app.agentMessagesRemoteTabs())
            (tab.tabId, tab.machineIds.join(' ')),
        ],
        [(app1, 'studio'), (web, 'laptop')],
      );
    });

    test('a tab asks this computer and its connected machines', () {
      expect(
        app.agentMessageMachines(app.activeSwarmId),
        isEmpty,
        reason: 'no local daemon and no panes',
      );
      app.adoptSessionForTest(
        TerminalSession(
          machineId: 'studio',
          agentId: 'lead',
          agentName: 'Lead',
          engineId: 'codex',
          send: (_, _) async => true,
          sendBinary: (_) async => true,
        ),
      );
      expect(app.agentMessageMachines(app.activeSwarmId), ['studio']);
      app.machineStates['studio']!.connectionStatus =
          ConnectionStatus.disconnected;
      expect(app.agentMessageMachines(app.activeSwarmId), isEmpty);
    });
  });
}
