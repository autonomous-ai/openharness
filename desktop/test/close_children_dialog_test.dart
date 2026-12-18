// The warning before a close that stops an agent that started harnesses, as a
// person meets it: the count line, Close all, Only and Cancel (#5704).
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_stream.dart';
import 'package:harness/logging/log_stream_sinks.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/close_children.dart';
import 'package:harness/widgets/close_children_dialog.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_state_test.dart' show createApp;

/// A parents' daemon: each `agent_messages` request kept, and answered by
/// [children] or [keep].
class _Daemon extends WsConn {
  _Daemon()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  final sent = <Map<String, dynamic>>[];
  Future<Map<String, dynamic>> Function(Map<String, dynamic> payload) children =
      (_) async => _none;
  Future<Map<String, dynamic>> Function(Map<String, dynamic> payload) keep = (
    _,
  ) async => {'notKept': <Object>[]};

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    if (type != 'agent_messages') return Future.value(const {});
    sent.add(Map.of(payload));
    return payload['action'] == 'children' ? children(payload) : keep(payload);
  }

  List<Object?> get actions => [for (final p in sent) p['action']];
}

const _none = {'here': 0, 'away': <Object>[], 'notAsked': <Object>[]};

Map<String, dynamic> _counted(
  int here, {
  List<Map<String, Object?>> away = const [],
  List<Map<String, Object?>> notAsked = const [],
}) => {'here': here, 'away': away, 'notAsked': notAsked};

Map<String, Object?> _studio([int? count]) => {
  'machineId': 'm2',
  'name': 'Mac Studio',
  'count': count,
};

Future<Map<String, dynamic>> _refuse(String code) => Future.error(
  WsRequestFailure(responseType: 'agent_messages_result', code: code),
);

Agent _agent(String id, String name, {String status = 'active'}) =>
    Agent(id: id, name: name, engine: 'claude', status: status);

final _builder08 = _agent('b8', 'Builder08');

LogStream _captureLog() {
  final previous = appLog;
  final stream = LogStream();
  appLog = StreamAppLog(stream);
  addTearDown(() => appLog = previous);
  return stream;
}

/// This computer, `m`, whose daemon is [daemons]' `m`; each other machine id
/// its own daemon.
AppNotifier _app(Map<String, _Daemon> daemons) {
  final app = createApp(
    connected: true,
    connectionForTest: (machineId) => daemons[machineId]!,
  );
  addTearDown(app.dispose);
  app.stateOf('m')!.localOnly = true;
  return app;
}

/// Opens the warning for [targets] as a close does, and returns what it
/// answered once it has.
Future<CloseChildrenResult? Function()> _warn(
  WidgetTester tester,
  AppNotifier app,
  List<(String, Agent)> targets,
) async {
  CloseChildrenResult? result;
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              final warning = await askChildrenWarning(app, targets);
              result = warning == null || !context.mounted
                  ? const CloseChildrenResult(CloseChildren.none)
                  : await showChildrenWarning(context, app, warning);
            },
            child: const Text('close'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('close'));
  await tester.pumpAndSettle();
  return () => result;
}

/// The dialog's button reading [label], of whichever kind.
Finder _button(String label) => find.ancestor(
  of: find.text(label),
  matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
);

bool _held(WidgetTester tester, String label) =>
    tester.widget<ButtonStyleButton>(_button(label)).onPressed == null;

void main() {
  testWidgets('no children, or an older computer: no dialog, none', (
    tester,
  ) async {
    final daemon = _Daemon();
    final app = _app({'m': daemon});

    var result = await _warn(tester, app, [('m', _builder08)]);
    expect(result()!.choice, CloseChildren.none);
    expect(find.text('Close Builder08?'), findsNothing);
    expect(daemon.sent.single, {
      'action': 'children',
      'agentIds': ['b8'],
      'closing': ['b8'],
    });

    daemon.children = (_) => _refuse('UNKNOWN_ACTION');
    result = await _warn(tester, app, [('m', _builder08)]);
    expect(result()!.choice, CloseChildren.none);
    expect(find.text('Close Builder08?'), findsNothing);

    // A stopped harness stops nothing: nothing is asked.
    daemon.sent.clear();
    result = await _warn(tester, app, [
      ('m', _agent('b9', 'Builder09', status: 'stopped')),
    ]);
    expect(result()!.choice, CloseChildren.none);
    expect(daemon.sent, isEmpty);
  });

  testWidgets('the title, the count line, and Close all, Only and Cancel', (
    tester,
  ) async {
    final daemon = _Daemon()..children = (_) async => _counted(2);
    final app = _app({'m': daemon});

    var result = await _warn(tester, app, [('m', _builder08)]);
    expect(find.text('Close Builder08?'), findsOneWidget);
    expect(find.text('It started 2 harnesses here.'), findsOneWidget);
    for (final label in ['Close all', 'Only Builder08', 'Cancel']) {
      expect(_button(label), findsOneWidget);
    }
    await tester.tap(_button('Cancel'));
    await tester.pumpAndSettle();
    expect(result()!.choice, CloseChildren.cancel);
    expect(find.text('Close Builder08?'), findsNothing);
    expect(daemon.actions, ['children']);

    // Several parents, one of them stopped: one warning with the total of
    // the live ones, asked once.
    daemon.sent.clear();
    daemon.children = (_) async => _counted(3);
    result = await _warn(tester, app, [
      ('m', _builder08),
      ('m', _agent('s1', 'Scout')),
      ('m', _agent('b9', 'Builder09', status: 'stopped')),
    ]);
    expect(daemon.sent.single['agentIds'], ['b8', 's1']);
    expect(daemon.sent.single['closing'], ['b8', 's1']);
    expect(find.text('Close 2 harnesses?'), findsOneWidget);
    expect(find.text('It started 3 harnesses here.'), findsOneWidget);
    expect(_button('Only these'), findsOneWidget);
    await tester.tap(_button('Cancel'));
    await tester.pumpAndSettle();

    // Parents on two computers: each asked once, one warning with the total;
    // an older one's parents count as none.
    final studio = _Daemon()..children = (_) async => _counted(1);
    final old = _Daemon()..children = (_) => _refuse('UNKNOWN_ACTION');
    final two = _app({'m': daemon, 'm2': studio, 'm3': old});
    two.machineStates['m2'] = MachineState(
      const Machine(
        machineId: 'm2',
        authMode: MachineAuthMode.remote,
        name: 'Mac Studio',
      ),
    );
    daemon.sent.clear();
    daemon.children = (_) async => _counted(2);
    result = await _warn(tester, two, [
      ('m', _builder08),
      ('m2', _agent('s1', 'Scout')),
      ('m3', _agent('o1', 'Old')),
    ]);
    expect(daemon.sent.single['agentIds'], ['b8']);
    expect(studio.sent.single['agentIds'], ['s1']);
    expect(old.sent.single['agentIds'], ['o1']);
    // Each computer hears every harness the close stops: one of them may be
    // a child of a parent on another computer, which closes anyway.
    for (final asked in [daemon, studio, old]) {
      expect(asked.sent.single['closing'], ['b8', 's1', 'o1']);
    }
    expect(find.text('Close 3 harnesses?'), findsOneWidget);
    expect(
      find.text('It started 3 harnesses: 2 here, 1 on Mac Studio.'),
      findsOneWidget,
    );
    await tester.tap(_button('Cancel'));
    await tester.pumpAndSettle();
    expect(result()!.choice, CloseChildren.cancel);
  });

  testWidgets(
    'the ask failed: the warning with no count, and the three choices',
    (tester) async {
      final daemon = _Daemon()
        ..children = ((_) => _refuse('MESSAGES_UNAVAILABLE'))
        ..keep = ((_) => _refuse('MESSAGES_UNAVAILABLE'));
      final app = _app({'m': daemon});

      final result = await _warn(tester, app, [('m', _builder08)]);
      expect(find.text('Close Builder08?'), findsOneWidget);
      expect(find.text('Could not check what it started.'), findsOneWidget);
      final words = tester
          .widgetList<Text>(find.byType(Text))
          .map((t) => t.data ?? '')
          .join(' ');
      // No count: no word starts with a digit (the name's own do not).
      expect(words, isNot(contains(RegExp(r'(^|\s)\d'))));
      for (final label in ['Close all', 'Only Builder08', 'Cancel']) {
        expect(_button(label), findsOneWidget);
      }
      await tester.tap(_button('Close all'));
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.all);

      // One computer of several that could not be checked makes the whole
      // warning unchecked.
      final studio = _Daemon()..children = (_) async => _counted(4);
      daemon.children = (_) => _refuse('MESSAGES_UNAVAILABLE');
      final two = _app({'m': daemon, 'm2': studio});
      await _warn(tester, two, [
        ('m2', _agent('s1', 'Scout')),
        ('m', _builder08),
      ]);
      expect(find.text('Could not check what it started.'), findsOneWidget);
      expect(find.textContaining('4'), findsNothing);
      await tester.tap(_button('Cancel'));
      await tester.pumpAndSettle();
    },
  );

  testWidgets(
    'Counting… for each other computer, then its count; a failed second answer says it did not answer',
    (tester) async {
      final daemon = _Daemon();
      final app = _app({'m': daemon});
      final second = Completer<Map<String, dynamic>>();
      daemon.children = (payload) async => payload['away'] == true
          ? second.future
          : _counted(2, away: [_studio()]);

      final result = await _warn(tester, app, [('m', _builder08)]);
      expect(daemon.sent, [
        {
          'action': 'children',
          'agentIds': ['b8'],
          'closing': ['b8'],
        },
        {
          'action': 'children',
          'agentIds': ['b8'],
          'closing': ['b8'],
          'away': true,
        },
      ]);
      expect(
        find.text('It started 2 harnesses here. Counting on Mac Studio…'),
        findsOneWidget,
      );
      // Every button is there from the start.
      for (final label in ['Close all', 'Only Builder08', 'Cancel']) {
        expect(_held(tester, label), isFalse);
      }
      second.complete(_counted(2, away: [_studio(1)]));
      await tester.pumpAndSettle();
      expect(
        find.text('It started 3 harnesses: 2 here, 1 on Mac Studio.'),
        findsOneWidget,
      );
      await tester.tap(_button('Cancel'));
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.cancel);

      daemon.children = (payload) async => payload['away'] == true
          ? _refuse('MESSAGES_UNAVAILABLE')
          : _counted(2, away: [_studio()]);
      await _warn(tester, app, [('m', _builder08)]);
      expect(find.text('It started 2 harnesses here.'), findsOneWidget);
      expect(find.text(notAnsweredLine('Mac Studio')), findsOneWidget);
      expect(find.textContaining('Counting'), findsNothing);
      await tester.tap(_button('Cancel'));
      await tester.pumpAndSettle();
    },
  );

  testWidgets('a computer that did not answer is said in one line', (
    tester,
  ) async {
    final daemon = _Daemon()
      ..children = (_) async => _counted(
        1,
        notAsked: [
          {'machineId': 'm2', 'name': 'Mac Studio'},
        ],
      );
    final app = _app({'m': daemon});

    await _warn(tester, app, [('m', _builder08)]);
    expect(find.text('It started 1 harness here.'), findsOneWidget);
    expect(find.text(notAnsweredLine('Mac Studio')), findsOneWidget);
    await tester.tap(_button('Cancel'));
    await tester.pumpAndSettle();

    // Nothing counted, and the one computer left did not answer: its line
    // alone.
    daemon.children = (_) async => _counted(
      0,
      notAsked: [
        {'machineId': 'm2', 'name': 'Mac Studio'},
      ],
    );
    await _warn(tester, app, [('m', _builder08)]);
    expect(find.text(notAnsweredLine('Mac Studio')), findsOneWidget);
    expect(find.textContaining('It started'), findsNothing);
  });

  testWidgets('Cancel has focus, so Return is Cancel; Escape is Cancel', (
    tester,
  ) async {
    final daemon = _Daemon()..children = (_) async => _counted(2);
    final app = _app({'m': daemon});

    var result = await _warn(tester, app, [('m', _builder08)]);
    expect(
      Focus.of(tester.element(find.text('Cancel'))).hasPrimaryFocus,
      isTrue,
    );
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(result()!.choice, CloseChildren.cancel);
    expect(daemon.actions, ['children']);

    result = await _warn(tester, app, [('m', _builder08)]);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(result()!.choice, CloseChildren.cancel);
    expect(find.text('Close Builder08?'), findsNothing);
  });

  testWidgets(
    'Close all drops any keep first, and closes even when that fails',
    (tester) async {
      final daemon = _Daemon()..children = (_) async => _counted(2);
      final app = _app({'m': daemon});
      final drop = Completer<Map<String, dynamic>>();
      daemon.keep = (_) => drop.future;

      var result = await _warn(tester, app, [('m', _builder08)]);
      await tester.tap(_button('Close all'));
      await tester.pump();
      expect(daemon.sent.last, {
        'action': 'keep_children',
        'agentIds': ['b8'],
        'keep': false,
      });
      // Held until the keep is dropped.
      expect(result(), isNull);
      expect(_held(tester, 'Close all'), isTrue);
      expect(_held(tester, 'Only Builder08'), isTrue);
      drop.complete({'notKept': <Object>[]});
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.all);

      final log = _captureLog();
      daemon.keep = (_) => _refuse('MESSAGES_UNAVAILABLE');
      result = await _warn(tester, app, [('m', _builder08)]);
      await tester.tap(_button('Close all'));
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.all);
      expect(find.text('Close Builder08?'), findsNothing);
      expect(
        [
          for (final e in log.entries)
            if (e.category == 'close' && e.level == AppLogLevel.warn) e.message,
        ],
        ['children ask: unavailable'],
      );
    },
  );

  testWidgets(
    'Only keeps on each computer before it returns, and says a failure there',
    (tester) async {
      final daemon = _Daemon()..children = (_) async => _counted(2);
      final app = _app({'m': daemon});
      final kept = Completer<Map<String, dynamic>>();
      daemon.keep = (_) => kept.future;

      var result = await _warn(tester, app, [('m', _builder08)]);
      await tester.tap(_button('Only Builder08'));
      await tester.pump();
      expect(daemon.sent.last, {
        'action': 'keep_children',
        'agentIds': ['b8'],
      });
      expect(result(), isNull);
      expect(_held(tester, 'Close all'), isTrue);
      expect(_held(tester, 'Only Builder08'), isTrue);
      kept.complete({
        'notKept': [
          {'machineId': 'm3', 'name': 'Linux box'},
        ],
      });
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.only);
      expect(result()!.notKept, [
        'Linux box did not keep them: they close with Builder08.',
      ]);

      // The parents' computer could not keep them: nothing is closed, the
      // dialog stays and says so.
      daemon.keep = (_) => _refuse('MESSAGES_UNAVAILABLE');
      result = await _warn(tester, app, [('m', _builder08)]);
      await tester.tap(_button('Only Builder08'));
      await tester.pumpAndSettle();
      expect(result(), isNull);
      expect(
        find.text('Could not keep its harnesses. Nothing was closed.'),
        findsOneWidget,
      );
      expect(_held(tester, 'Only Builder08'), isFalse);
      await tester.tap(_button('Cancel'));
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.cancel);
    },
  );

  testWidgets(
    'Only: a computer that did not keep them is said once, however many parents\' computers name it',
    (tester) async {
      Map<String, dynamic> linuxBox(_) => {
        'notKept': [
          {'machineId': 'm3', 'name': 'Linux box'},
        ],
      };
      final daemon = _Daemon()
        ..children = ((_) async => _counted(1))
        ..keep = ((payload) async => linuxBox(payload));
      final studio = _Daemon()
        ..children = ((_) async => _counted(1))
        ..keep = ((payload) async => linuxBox(payload));
      final app = _app({'m': daemon, 'm2': studio});

      final result = await _warn(tester, app, [
        ('m', _builder08),
        ('m2', _agent('s1', 'Scout')),
      ]);
      await tester.tap(_button('Only these'));
      await tester.pumpAndSettle();
      expect(result()!.notKept, [
        'Linux box did not keep them: they close with these harnesses.',
      ]);
    },
  );

  testWidgets(
    'Cancel and Escape are held while a keep is in flight, so a keep never lands after a Cancel',
    (tester) async {
      final daemon = _Daemon()..children = (_) async => _counted(2);
      final app = _app({'m': daemon});
      var kept = Completer<Map<String, dynamic>>();
      daemon.keep = (_) => kept.future;

      var result = await _warn(tester, app, [('m', _builder08)]);
      await tester.tap(_button('Only Builder08'));
      await tester.pump();
      expect(_held(tester, 'Cancel'), isTrue);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pump();
      expect(result(), isNull);
      // A click outside the dialog is a Cancel too.
      await tester.tapAt(const Offset(4, 4));
      await tester.pump();
      expect(result(), isNull);
      expect(find.text('Close Builder08?'), findsOneWidget);
      kept.complete({'notKept': <Object>[]});
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.only);

      // Close all's drop, the same.
      kept = Completer<Map<String, dynamic>>();
      result = await _warn(tester, app, [('m', _builder08)]);
      await tester.tap(_button('Close all'));
      await tester.pump();
      expect(_held(tester, 'Cancel'), isTrue);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pump();
      expect(result(), isNull);
      kept.complete({'notKept': <Object>[]});
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.all);
    },
  );

  testWidgets(
    'a guest on a shared computer: its counts, Close all and Cancel, no Only',
    (tester) async {
      final daemon = _Daemon()..children = (_) async => _counted(2);
      final shared = _Daemon()..children = (_) async => _counted(1);
      final app = _app({'m': daemon, 'm2': shared});
      app.machineStates['m2'] = MachineState(
        const Machine(
          machineId: 'm2',
          authMode: MachineAuthMode.remote,
          name: 'Mac Studio',
          machineShare: MachineShare(
            ownerName: 'Owner',
            ownerEmail: 'owner@example.com',
            via: 'email',
            added: false,
          ),
        ),
      );

      var result = await _warn(tester, app, [('m2', _agent('s1', 'Scout'))]);
      expect(find.text('Close Scout?'), findsOneWidget);
      expect(find.text('It started 1 harness on Mac Studio.'), findsOneWidget);
      expect(_button('Close all'), findsOneWidget);
      expect(_button('Cancel'), findsOneWidget);
      expect(find.textContaining('Only'), findsNothing);
      await tester.tap(_button('Close all'));
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.all);

      // With the person's own computer too: keep_children is the owner's,
      // so Only could not keep the shared computer's.
      result = await _warn(tester, app, [
        ('m', _builder08),
        ('m2', _agent('s1', 'Scout')),
      ]);
      expect(
        find.text('It started 3 harnesses: 2 here, 1 on Mac Studio.'),
        findsOneWidget,
      );
      expect(find.textContaining('Only'), findsNothing);
      await tester.tap(_button('Cancel'));
      await tester.pumpAndSettle();
      expect(result()!.choice, CloseChildren.cancel);
    },
  );

  testWidgets('an automatic name gives way to its title, as everywhere', (
    tester,
  ) async {
    final daemon = _Daemon()
      ..children = ((_) async => _counted(2))
      ..keep = ((_) async => {
        'notKept': [
          {'machineId': 'm3', 'name': 'Linux box'},
        ],
      });
    final app = _app({'m': daemon});
    const titled = Agent(
      id: 'h3',
      name: 'harness-3',
      title: 'Fix login',
      engine: 'claude',
      status: 'active',
    );

    final result = await _warn(tester, app, [('m', titled)]);
    expect(find.text('Close Fix login?'), findsOneWidget);
    await tester.tap(_button('Only Fix login'));
    await tester.pumpAndSettle();
    expect(result()!.notKept, [
      'Linux box did not keep them: they close with Fix login.',
    ]);
  });

  testWidgets('each choice is logged once by kind, with no name', (
    tester,
  ) async {
    final daemon = _Daemon()..children = (_) async => _counted(2);
    final app = _app({'m': daemon});
    final log = _captureLog();

    for (final label in ['Close all', 'Only Builder08', 'Cancel']) {
      await _warn(tester, app, [('m', _builder08)]);
      await tester.tap(_button(label));
      await tester.pumpAndSettle();
    }
    final close = [
      for (final e in log.entries.reversed)
        if (e.category == 'close') e.message,
    ];
    expect(close, ['children: all', 'children: only', 'children: cancel']);
    expect(close.join(' '), isNot(contains('Builder08')));
  });
}
