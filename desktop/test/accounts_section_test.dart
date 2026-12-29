/// Settings ▸ Agents ▸ Accounts (#5661), clicked through as a person does, over computers that answer as the accounts
/// service does (cli/src/services/accounts.ts).
library;

import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/accounts_models.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/settings/sections/accounts/accounts_section.dart';
import 'package:harness/settings/sections/usage_panels.dart';
import 'package:harness/shared/theme/app_icons.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/widgets/app_icon_button.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/pane_list.dart';
import 'package:harness/ws/ws_conn.dart';

typedef _Json = Map<String, dynamic>;

final _now = DateTime.fromMillisecondsSinceEpoch(1790000000000);

/// What a Mac's daemon says of a Codex account whose sign-in check it ended (#6006).
const _keychain =
    "Codex may be waiting for keychain access. Allow it, then refresh.";

_Json _read(
  double used, {
  Duration resets = const Duration(hours: 3, minutes: 11),
}) => {
  'window': 'seven_day',
  'usedPercent': used,
  'resetsAt': _now.add(resets).millisecondsSinceEpoch,
  'at': _now.millisecondsSinceEpoch,
};

_Json _account(
  String id, {
  String? key,
  int? number,
  String? name,
  String? email,
  String state = 'in',
  List<_Json> usage = const [],
  _Json more = const {},
}) => {
  'id': id,
  'key': key ?? id,
  'number': number,
  'name': name,
  'email': state == 'in' ? email ?? '$id@example.invalid' : null,
  'organization': state == 'in' ? 'Example Org' : null,
  'plan': state == 'in' ? 'max' : null,
  'state': state,
  'inUse': false,
  'limitedUntil': null,
  'usage': usage,
  ...more,
};

/// One computer's accounts service.
class _Service {
  _Service(this.claude, {this.codex = const []});

  List<_Json> claude;
  final List<_Json> codex;
  List<_Json> notHere = [];
  String? sameAsDefault;
  final asked = <_Json>[];

  /// What it answers in place of doing anything.
  String? refuse;

  /// Holds every answer until it completes.
  Completer<void>? hold;

  Future<_Json> answer(String type, _Json payload) async {
    asked.add({'type': type, ...payload});
    await hold?.future;
    if (refuse case final code?) {
      throw WsRequestFailure(responseType: '${type}_result', code: code);
    }
    switch (payload['action']) {
      case 'order':
        final ids = payload['ids'] as List;
        claude = [
          claude.first,
          for (final id in ids) claude.firstWhere((each) => each['id'] == id),
        ];
      case 'dismiss':
        sameAsDefault = null;
    }
    return {
      'engines': [
        {
          ..._inUse('claude', claude),
          'sameAsDefault': ?sameAsDefault,
          'notHere': notHere,
        },
        if (codex.isNotEmpty)
          {..._inUse('codex', codex), 'notHere': <Object?>[]},
      ],
    };
  }

  /// Of every engine one account is in use: System default until another is picked.
  static _Json _inUse(String engine, List<_Json> accounts) {
    final used = accounts.firstWhere(
      (each) => each['inUse'] == true,
      orElse: () => accounts.first,
    )['id'];
    return {
      'engine': engine,
      'newAgents': used,
      'accounts': [
        for (final each in accounts) {...each, 'inUse': each['id'] == used},
      ],
    };
  }
}

class _Daemon extends WsConn {
  _Daemon(String id, this.service)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final _Service service;

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) => service.answer(type, payload);
}

class _Fixture {
  _Fixture(this.tester) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) => _Daemon(id, services[id]!),
    );
    addTearDown(app.dispose);
  }

  final WidgetTester tester;
  final services = <String, _Service>{};
  late final AppNotifier app;

  void add(
    String name,
    _Service service, {
    bool here = false,
    bool online = true,
    MachineShare? share,
  }) {
    services[name] = service;
    final machine = Machine(
      machineId: name,
      name: name,
      authMode: MachineAuthMode.remote,
      status: online ? 'online' : 'offline',
      machineShare: share,
    );
    app.machines.add(machine);
    app.machineStates[name] = MachineState(machine)
      ..nodeOnline = online
      ..localOnly = here
      ..connectionStatus = online
          ? ConnectionStatus.connected
          : ConnectionStatus.disconnected;
  }

  Future<void> show({
    Size size = const Size(1100, 900),
    double text = 1,
    AddAccountSlot? addAccount,
    AccountMenuSlot? menu,
    AccountSignInSlot? onSignIn,
    String? opensOn,
    bool settles = true,
  }) async {
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = size;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: TextScaler.linear(text)),
          child: grid.BrightnessScope(child: child!),
        ),
        home: Scaffold(
          body: AccountsSection(
            notifier: app,
            clock: MinuteClock(now: () => _now),
            addAccount: addAccount,
            menu: menu,
            onSignIn: onSignIn,
            opensOn: opensOn,
          ),
        ),
      ),
    );
    if (settles) await tester.pumpAndSettle();
  }

  Finder row(String id) => find.byKey(ValueKey('account:$id'));
  Finder within(String id, Finder what) =>
      find.descendant(of: row(id), matching: what);
  void has(String id, String text) =>
      expect(within(id, find.text(text)), findsOneWidget, reason: text);

  /// The added rows, from the top.
  List<String> shown(List<String> ids) =>
      ids.where((id) => row(id).evaluate().isNotEmpty).toList()..sort(
        (a, b) => tester
            .getTopLeft(row(a))
            .dy
            .compareTo(tester.getTopLeft(row(b)).dy),
      );

  /// Drags [id] by its handle over [to].
  Future<void> drag(String id, {required String over}) async {
    final handle = within(id, find.byIcon(AppIcons.gripVertical));
    final drag = await tester.startGesture(
      tester.getCenter(handle),
      kind: PointerDeviceKind.mouse,
    );
    await tester.pump(kPressTimeout);
    final way = tester.getCenter(row(over)) - tester.getCenter(row(id));
    for (var i = 0; i < 10; i++) {
      await drag.moveBy(Offset(0, way.dy * 1.2 / 10));
      await tester.pump(const Duration(milliseconds: 20));
    }
    await drag.up();
  }

  Iterable<_Json> updates(String machine) => services[machine]!.asked.where(
    (each) => each['type'] == 'accounts_update',
  );
}

List<_Json> _people() => [
  _account(
    'default',
    name: 'Personal',
    email: 'ada@example.invalid',
    usage: [_read(4)],
    more: {'inUse': true},
  ),
  _account(
    'work',
    number: 1,
    name: 'Work',
    email: 'grace@example.invalid',
    usage: [_read(61)],
  ),
  _account('lab', number: 3, state: 'out'),
];

void main() {
  testWidgets(
    'an engine has System default first, then the count, the search and the added accounts in order',
    (tester) async {
      final f = _Fixture(tester);
      f.add(
        'Mac Studio',
        _Service(_people(), codex: [_account('codex', state: 'out')]),
        here: true,
      );
      await f.show();
      expect(find.text('Claude Code'), findsOneWidget);
      expect(find.text('Codex'), findsOneWidget);
      f
        ..has('default', 'System default · Personal')
        ..has('default', 'Active')
        ..has('default', 'ada@example.invalid · Example Org · Max')
        ..has('default', '4% used · resets in 3h 11m')
        ..has('work', 'Work')
        ..has('work', '61% used · resets in 3h 11m')
        ..has('lab', 'Account 3')
        ..has('lab', 'Sign in to see usage')
        ..has('codex', 'System default')
        ..has('codex', 'Active');
      expect(f.within('work', find.text('Active')), findsNothing);
      expect(find.text('2 accounts'), findsOneWidget);
      expect(f.shown(['lab', 'work', 'default']), ['default', 'work', 'lab']);
      expect(
        tester.getTopLeft(find.text('2 accounts')).dy,
        inExclusiveRange(
          tester.getTopLeft(f.row('default')).dy,
          tester.getTopLeft(f.row('work')).dy,
        ),
      );
      expect(
        tester.widget<UsageBar>(f.within('work', find.byType(UsageBar))).share,
        closeTo(.61, .001),
      );
      // Its colour fills it: a box of colour alone has no height of its own.
      final colour = find.descendant(
        of: find.byType(UsageBar),
        matching: find.byType(ColoredBox),
      );
      for (final box in colour.evaluate()) {
        expect(box.size!.height, 5);
      }
      expect(f.within('lab', find.byType(UsageBar)), findsNothing);
      // System default has no place to be dragged to.
      final handle = find.byIcon(AppIcons.gripVertical);
      expect(f.within('default', handle), findsNothing);
      expect(f.within('work', handle), findsOneWidget);
      // What another part brings is not there without it.
      expect(find.text('Sign in'), findsNothing);
      expect(find.text('Other machines'), findsNothing);
    },
  );

  testWidgets('each state says itself, and no reading is never a percentage', (
    tester,
  ) async {
    final f = _Fixture(tester);
    f.add(
      'Mac Studio',
      _Service([
        _account('default'),
        _account('key', number: 1, state: 'apiKey'),
        // The one in use stays it while its folder is gone.
        _account('gone', number: 2, state: 'missing', more: {'inUse': true}),
        _account('odd', number: 3, state: 'unknown'),
        _account(
          'full',
          number: 4,
          name: 'me@example.invalid',
          usage: [_read(100)],
          more: {
            'limitedUntil': _now
                .add(const Duration(hours: 2, minutes: 5))
                .millisecondsSinceEpoch,
          },
        ),
      ]),
      here: true,
    );
    await f.show();
    f
      ..has('key', 'Uses an API key')
      ..has('gone', 'Folder not found')
      ..has('gone', 'Active')
      ..has('odd', "Couldn't check the sign-in")
      ..has('full', 'me@example.invalid · Account 4')
      // Its week is spent too: Limited until the later reset (#6267).
      ..has('full', 'Limited · resets in 3h 11m');
    expect(f.within('default', find.textContaining('%')), findsNothing);
    expect(f.within('default', find.byType(UsageBar)), findsNothing);
  });

  testWidgets(
    'a Codex account its computer couldn\'t check says why in its computer\'s words',
    (tester) async {
      final f = _Fixture(tester);
      f.add(
        'Mac Studio',
        _Service(
          _people(),
          codex: [
            _account(
              'codex',
              state: 'unknown',
              more: {'unknownLine': _keychain},
            ),
            _account('codex-plain', number: 1, state: 'unknown'),
          ],
        ),
        here: true,
      );
      await f.show();
      f
        ..has('codex', _keychain)
        ..has('codex-plain', "Couldn't check the sign-in");
      expect(
        f.within('codex', find.text("Couldn't check the sign-in")),
        findsNothing,
      );
      // Its refresh, which the line asks for, is on the row.
      await tester.tap(
        f.within('codex', find.byTooltip('Refresh System default')),
      );
      await tester.pumpAndSettle();
      expect(f.services['Mac Studio']!.asked.last, {
        'type': 'accounts_list',
        'refresh': 'codex',
      });
    },
  );

  testWidgets(
    'a signed-in account read with nothing says so, one not read yet is blank',
    (tester) async {
      final f = _Fixture(tester);
      f.add(
        'Mac Studio',
        _Service([
          _account('default'),
          _account('work', number: 1, more: {'usageUnavailable': true}),
        ]),
        here: true,
      );
      await f.show();
      f.has('work', 'Usage unavailable');
      expect(f.within('default', find.text('Usage unavailable')), findsNothing);
    },
  );

  testWidgets('the search narrows the rows, which are not dragged meanwhile', (
    tester,
  ) async {
    final f = _Fixture(tester);
    f.add('Mac Studio', _Service(_people()), here: true);
    await f.show();
    final search = find.byKey(const ValueKey('accounts-search:claude'));
    for (final (query, left) in [
      ('WOR', ['work']),
      ('grace', ['work']),
      ('account 3', ['lab']),
    ]) {
      await tester.enterText(search, query);
      await tester.pumpAndSettle();
      expect(f.shown(['work', 'lab']), left, reason: query);
    }
    expect(find.byIcon(AppIcons.gripVertical), findsNothing);
    await tester.enterText(search, 'nobody');
    await tester.pumpAndSettle();
    expect(find.text('No accounts match'), findsOneWidget);
    expect(f.row('default'), findsOneWidget);
    await tester.enterText(search, '');
    await tester.pumpAndSettle();
    expect(f.shown(['work', 'lab']), ['work', 'lab']);
  });

  testWidgets(
    'a drag shows at once, is sent as the new order, and goes back with its line when it is refused',
    (tester) async {
      final f = _Fixture(tester);
      final service = _Service(_people());
      f.add('Mac Studio', service, here: true);
      await f.show();
      await f.drag('work', over: 'lab');
      await tester.pumpAndSettle();
      expect(f.updates('Mac Studio').single, {
        'type': 'accounts_update',
        'engine': 'claude',
        'action': 'order',
        'ids': ['lab', 'work'],
      });
      expect(f.shown(['work', 'lab']), ['lab', 'work']);

      service
        ..refuse = 'INTERNAL'
        ..hold = Completer();
      await f.drag('work', over: 'lab');
      await tester.pumpAndSettle();
      expect(f.shown(['work', 'lab']), ['work', 'lab']);
      service.hold!.complete();
      await tester.pumpAndSettle();
      expect(f.shown(['work', 'lab']), ['lab', 'work']);
      expect(find.text("Couldn't save that. Try again."), findsOneWidget);

      service
        ..refuse = null
        ..hold = null;
      await f.drag('work', over: 'lab');
      await tester.pumpAndSettle();
      expect(f.shown(['work', 'lab']), ['work', 'lab']);
      expect(find.text("Couldn't save that. Try again."), findsNothing);
    },
  );

  testWidgets(
    'a list that changes under a drag ends it, and nothing is moved',
    (tester) async {
      final f = _Fixture(tester);
      final service = _Service(_people());
      f.add('Mac Studio', service, here: true);
      await f.show();
      final drag = await tester.startGesture(
        tester.getCenter(f.within('work', find.byIcon(AppIcons.gripVertical))),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pump(kPressTimeout);
      await drag.moveBy(const Offset(0, 30));
      await tester.pump();
      service.claude = [..._people(), _account('new', number: 4, name: 'New')];
      unawaited(f.app.accounts.refresh('Mac Studio'));
      await tester.pumpAndSettle();
      await drag.moveBy(const Offset(0, 200));
      await drag.up();
      await tester.pumpAndSettle();
      expect(f.updates('Mac Studio'), isEmpty);
      expect(f.shown(['work', 'lab', 'new']), ['work', 'lab', 'new']);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'a row is read afresh by its own button, which turns until it is',
    (tester) async {
      final f = _Fixture(tester);
      final service = _Service(_people());
      f.add('Mac Studio', service, here: true);
      await f.show();
      service.hold = Completer();
      final button = f.within('work', find.byType(AppIconButton));
      expect(tester.widget<AppIconButton>(button).tooltip, 'Refresh Work');
      await tester.tap(button);
      await tester.pump();
      expect(tester.widget<AppIconButton>(button).spinning, isTrue);
      expect(service.asked.last, {'type': 'accounts_list', 'refresh': 'work'});
      service.claude[1]['usage'] = [_read(70)];
      service.hold!.complete();
      await tester.pumpAndSettle();
      expect(tester.widget<AppIconButton>(button).spinning, isFalse);
      f.has('work', '70% used · resets in 3h 11m');
    },
  );

  testWidgets(
    'the same account twice is said: System default\'s once, until it is dismissed',
    (tester) async {
      final f = _Fixture(tester);
      final service = _Service([
        _account('default', key: 'w'),
        _account(
          'work',
          key: 'w',
          number: 1,
          name: 'Work',
          more: {'sameAs': 'default'},
        ),
        _account('lab', key: 'l', number: 2, name: 'Lab'),
        _account(
          'lab2',
          key: 'l',
          number: 3,
          name: 'Lab',
          more: {'sameAs': 'lab'},
        ),
      ])..sameAsDefault = 'work';
      f.add('Mac Studio', service, here: true);
      await f.show();
      f
        ..has('work', 'Same account as System default')
        ..has('lab2', 'Same account as Lab');
      expect(f.within('lab2', find.text('Dismiss')), findsNothing);
      await tester.tap(f.within('work', find.text('Dismiss')));
      await tester.pumpAndSettle();
      expect(f.updates('Mac Studio').single['action'], 'dismiss');
      expect(find.text('Same account as System default'), findsNothing);
      f.has('lab2', 'Same account as Lab');
    },
  );

  testWidgets(
    'an account signed in on another computer only has its row, with what to do',
    (tester) async {
      final f = _Fixture(tester);
      f.add(
        'Mac Studio',
        _Service(_people())
          ..notHere = [
            {
              'key': 't',
              'number': 4,
              'name': 'Team',
              'computers': ['MacBook Pro'],
            },
            {'key': 'u', 'number': 5, 'name': null, 'computers': <String>[]},
          ],
        here: true,
      );
      final signedIn = <(String, AccountEngine, AccountToSignIn)>[];
      await f.show(
        onSignIn: (computer, engine, account) async {
          signedIn.add((computer.name, engine, account));
          return null;
        },
      );
      final team = find.byKey(const ValueKey('account-elsewhere:t'));
      for (final text in ['Team', 'Sign in to Team on Mac Studio']) {
        expect(
          find.descendant(of: team, matching: find.text(text)),
          findsOneWidget,
        );
      }
      expect(find.text('Sign in to Account 5 on Mac Studio'), findsOneWidget);
      expect(find.text('2 accounts'), findsOneWidget);
      await tester.tap(
        find.descendant(of: team, matching: find.text('Sign in')),
      );
      await tester.tap(f.within('lab', find.text('Sign in')));
      expect(
        [for (final (computer, engine, _) in signedIn) (computer, engine)],
        [
          ('Mac Studio', AccountEngine.claude),
          ('Mac Studio', AccountEngine.claude),
        ],
      );
      // Which one was clicked, also when it has no folder here.
      expect(
        signedIn.first.$3,
        isA<AccountNotHere>().having((each) => each.account.key, 'key', 't'),
      );
      expect(
        signedIn.last.$3,
        isA<AccountHere>().having((each) => each.account.id, 'id', 'lab'),
      );
      expect(f.within('work', find.text('Sign in')), findsNothing);
    },
  );

  testWidgets(
    'one signed in on another computer only says Paused where it is',
    (tester) async {
      final f = _Fixture(tester);
      f.add(
        'Mac Studio',
        _Service(_people())
          ..notHere = [
            {
              'key': 't',
              'name': 'Team',
              'computers': <String>[],
              'paused': true,
            },
            {'key': 'u', 'name': 'Lab', 'computers': <String>[]},
          ],
        here: true,
      );
      await f.show();
      Finder within(String key, String text) => find.descendant(
        of: find.byKey(ValueKey('account-elsewhere:$key')),
        matching: find.text(text),
      );
      expect(within('t', 'Paused'), findsOneWidget);
      expect(within('u', 'Paused'), findsNothing);
    },
  );

  testWidgets(
    'the other computers have the same rows, menus and buttons under Other machines',
    (tester) async {
      final f = _Fixture(tester);
      f
        ..add('Mac Studio', _Service(_people()), here: true)
        ..add(
          'MacBook Pro',
          _Service([
            _account('default-b', key: 'default'),
            _account('lab-b', key: 'lab', number: 3, name: 'Lab'),
            _account(
              'work-b',
              key: 'work',
              number: 1,
              name: 'Work',
              usage: [_read(61)],
            ),
          ]),
        )
        ..add('Dell', _Service([]), online: false)
        ..add('Old box', _Service([])..refuse = 'UNSUPPORTED')
        ..add(
          'Theirs',
          _Service([]),
          share: const MachineShare(
            ownerName: 'Grace',
            ownerEmail: 'grace@example.invalid',
            via: 'email',
            added: true,
          ),
        );
      await f.show(
        addAccount: (computer, engine) =>
            Text('add ${engine.engine.name} on ${computer.name}'),
        menu: (computer, account, _, _, _, _) => Tooltip(
          message: 'menu ${account.id} on ${computer.name}',
          child: const Icon(AppIcons.ellipsis),
        ),
      );
      expect(find.text('add claude on Mac Studio'), findsOneWidget);
      expect(
        f.within('work', find.byTooltip('menu work on Mac Studio')),
        findsOneWidget,
      );
      expect(find.text('MacBook Pro · Dell'), findsOneWidget);
      // This computer is said once, over its accounts; the others have their names.
      expect(find.text('This machine'), findsOneWidget);
      expect(
        tester.getTopLeft(find.text('This machine')).dy,
        lessThan(tester.getTopLeft(find.text('Claude Code').first).dy),
      );
      expect(f.row('work-b'), findsNothing);
      await tester.tap(find.text('Other machines'));
      await tester.pumpAndSettle();
      expect(find.text('add claude on MacBook Pro'), findsOneWidget);
      expect(find.text('This machine'), findsOneWidget);
      f
        ..has('work-b', '61% used · resets in 3h 11m')
        ..has('default-b', 'System default');
      expect(
        f.within('work-b', find.byTooltip('menu work-b on MacBook Pro')),
        findsOneWidget,
      );
      expect(find.text("Dell is offline."), findsOneWidget);
      expect(find.textContaining('Old box'), findsNothing);
      expect(find.textContaining('Theirs'), findsNothing);
      expect(f.services['Theirs']!.asked, isEmpty);

      // A drag on either shows on both.
      await tester.ensureVisible(f.row('work-b'));
      await tester.pumpAndSettle();
      await f.drag('work-b', over: 'lab-b');
      await tester.pumpAndSettle();
      expect(f.updates('MacBook Pro').single['ids'], ['work-b', 'lab-b']);
      expect(f.shown(['work-b', 'lab-b']), ['work-b', 'lab-b']);
      expect(f.shown(['work', 'lab']), ['work', 'lab']);
      unawaited(
        f.app.accounts.order('MacBook Pro', AccountEngine.claude, [
          'lab-b',
          'work-b',
        ]),
      );
      await tester.pumpAndSettle();
      expect(f.shown(['work', 'lab']), ['lab', 'work']);
      unawaited(
        f.app.accounts.rename(
          'Mac Studio',
          f.app.accounts.of('Mac Studio').first.accounts.last,
          'Office',
        ),
      );
      await tester.pump();
      f.has('work-b', 'Office');
      await tester.pumpAndSettle();
    },
  );

  testWidgets(
    'a reading says its reset however old, and is none once its window has reset',
    (tester) async {
      final f = _Fixture(tester);
      _Json ago(Duration ago) => {
        ..._read(61),
        'at': _now.subtract(ago).millisecondsSinceEpoch,
      };
      f.add(
        'Mac Studio',
        _Service([
          _account('default', usage: [ago(const Duration(minutes: 12))]),
          _account(
            'work',
            number: 1,
            usage: [ago(const Duration(minutes: 61))],
          ),
          _account(
            'lab',
            number: 2,
            usage: [
              {...ago(Duration.zero), 'resetsAt': _now.millisecondsSinceEpoch},
            ],
          ),
        ]),
        here: true,
      );
      await f.show();
      f
        ..has('default', '61% used · resets in 3h 11m')
        ..has('work', '61% used · resets in 3h 11m')
        ..has('lab', 'Usage unavailable');
      expect(f.within('default', find.byType(UsageBar)), findsOneWidget);
      expect(f.within('work', find.byType(UsageBar)), findsOneWidget);
      expect(f.within('lab', find.byType(UsageBar)), findsNothing);
    },
  );

  group('opened for another computer', () {
    _Fixture fixture(WidgetTester tester) => _Fixture(tester)
      ..add(
        'Mac Studio',
        _Service([
          for (var i = 0; i < 24; i++)
            _account('here$i', number: i == 0 ? null : i),
        ]),
        here: true,
      )
      ..add(
        'MacBook Pro',
        _Service([
          for (var i = 0; i < 24; i++)
            _account('book$i', number: i == 0 ? null : i),
        ]),
      )
      ..add('Dell', _Service([_account('dell')]));
    final dell = find.byKey(const ValueKey('accounts-of:Dell'));
    final book = find.byKey(const ValueKey('accounts-of:MacBook Pro'));
    Rect page(WidgetTester tester) =>
        tester.getRect(find.byType(Scrollable).first);

    testWidgets('its part is unfolded and in view', (tester) async {
      final f = fixture(tester);
      await f.show(opensOn: 'MacBook Pro');
      expect(tester.getRect(book).top, closeTo(page(tester).top, 1));
      expect(f.row('book0').hitTestable(), findsOneWidget);
    });

    testWidgets('it stays in view while the lists over it are read', (
      tester,
    ) async {
      final f = fixture(tester);
      for (final each in f.services.values) {
        each.hold = Completer();
      }
      await f.show(opensOn: 'Dell', settles: false);
      for (final name in ['Dell', 'MacBook Pro', 'Mac Studio']) {
        f.services[name]!.hold!.complete();
        await tester.pump();
        await tester.pump();
        expect(page(tester).overlaps(tester.getRect(dell)), isTrue);
      }
      await tester.pumpAndSettle();
      expect(f.row('dell').hitTestable(), findsOneWidget);

      // Then it moves only as the person scrolls it.
      await tester.drag(find.byType(Scrollable).first, const Offset(0, 5000));
      await tester.pumpAndSettle();
      expect(f.row('here0').hitTestable(), findsOneWidget);
      unawaited(f.app.accounts.refreshAll());
      await tester.pumpAndSettle();
      expect(f.row('here0').hitTestable(), findsOneWidget);
    });

    testWidgets('a person who scrolls meanwhile stays where they are', (
      tester,
    ) async {
      final f = fixture(tester);
      final held = f.services['Dell']!.hold = Completer();
      await f.show(opensOn: 'Dell', settles: false);
      await tester.pump();
      await tester.pump();
      await tester.drag(find.byType(Scrollable).first, const Offset(0, 9000));
      await tester.pump();
      held.complete();
      await tester.pumpAndSettle();
      expect(f.row('here0').hitTestable(), findsOneWidget);
    });

    testWidgets('this computer, or one that is not there, opens it as ever', (
      tester,
    ) async {
      for (final name in ['Mac Studio', 'Gone', null]) {
        final f = fixture(tester);
        await f.show(opensOn: name);
        expect(f.row('here0').hitTestable(), findsOneWidget);
        expect(book, findsNothing);
        await tester.pumpWidget(const SizedBox());
      }
    });
  });

  testWidgets('a computer with no accounts service has nothing said of it', (
    tester,
  ) async {
    final f = _Fixture(tester);
    f.add('Mac Studio', _Service([])..refuse = 'UNSUPPORTED', here: true);
    await f.show();
    expect(find.byType(Text), findsOneWidget);
    expect(find.text('Accounts'), findsOneWidget);
  });

  testWidgets(
    'a computer whose list could not be read says so, and is asked again',
    (tester) async {
      final f = _Fixture(tester);
      final service = _Service(_people())..refuse = 'SERVICE_UNAVAILABLE';
      f.add('Mac Studio', service, here: true);
      await f.show();
      const line = "Couldn't read the accounts on Mac Studio.";
      // Asked a few times more first: it may be a moment late.
      expect(find.text(line), findsNothing);
      for (var i = 0; i < 3; i++) {
        await tester.pump(const Duration(seconds: 5));
      }
      expect(find.text(line), findsOneWidget);
      service.refuse = null;
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();
      expect(find.text(line), findsNothing);
      expect(f.row('work'), findsOneWidget);
    },
  );

  testWidgets('a computer that goes off while the screen is open says so', (
    tester,
  ) async {
    final f = _Fixture(tester);
    f.add('Mac Studio', _Service(_people()), here: true);
    await f.show();
    f.app.machineStates['Mac Studio']!
      ..nodeOnline = false
      ..connectionStatus = ConnectionStatus.disconnected;
    f.app.accounts.machineGone('Mac Studio');
    f.app.notifyListeners();
    await tester.pumpAndSettle();
    expect(f.row('work'), findsNothing);
    expect(find.text("Mac Studio is offline."), findsOneWidget);
  });

  testWidgets('back in front, it reads every computer again', (tester) async {
    final f = _Fixture(tester);
    f.add('Mac Studio', _Service(_people()), here: true);
    f.add('MacBook', _Service(_people()));
    await f.show();
    void become(AppLifecycleState state) =>
        tester.binding.handleAppLifecycleStateChanged(state);
    become(AppLifecycleState.inactive);
    become(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    for (final each in f.services.values) {
      expect(each.asked, hasLength(2));
    }
  });

  for (final (size, text) in const [
    (Size(555, 560), 2.0),
    (Size(360, 700), 2.0),
    (Size(360, 700), 1.0),
  ]) {
    testWidgets('lays out at $size with ${text}x text', (tester) async {
      final f = _Fixture(tester);
      final long = _account(
        'long',
        number: 12,
        name: 'n' * 64,
        email: 'somebody.with.a.long.name@mail.example.invalid',
        usage: [_read(100)],
        more: {'sameAs': 'default', 'inUse': true},
      );
      final gone = _account(
        'gone',
        number: 13,
        name: 'g' * 64,
        state: 'missing',
      );
      f
        ..add(
          'Mac Studio',
          _Service(
              [..._people(), long, gone],
              codex: [
                _account(
                  'codex',
                  state: 'unknown',
                  more: {'unknownLine': _keychain},
                ),
              ],
            )
            ..sameAsDefault = 'long'
            ..notHere = [
              {'key': 't', 'number': 4, 'name': 'T' * 64},
            ],
          here: true,
        )
        ..add(
          'MacBook Pro',
          _Service([
            ..._people().map((each) => {...each, 'id': '${each['id']}-b'}),
          ]),
        );
      await f.show(
        size: size,
        text: text,
        addAccount: (_, _) =>
            OutlinedButton(onPressed: () {}, child: const Text('Add account')),
        menu: (_, _, _, _, _, _) =>
            AppIconButton(icon: AppIcons.ellipsis, onPressed: () {}),
        onSignIn: (_, _, _) async => null,
      );
      f.has('gone', 'Folder not found');
      await tester.scrollUntilVisible(
        f.within('codex', find.text(_keychain)),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.scrollUntilVisible(
        find.text('Other machines'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(find.text('Other machines'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets(
    'an email is in no key and no semantics id, and the move of a row can be spoken',
    (tester) async {
      final semantics = tester.ensureSemantics();
      final f = _Fixture(tester);
      f.add('Mac Studio', _Service(_people()), here: true);
      await f.show();
      for (final element in find.byType(AccountsSection).evaluate()) {
        void visit(Element each) {
          expect('${each.widget.key ?? ''}', isNot(contains('@')));
          each.visitChildren(visit);
        }

        visit(element);
      }
      final moves = <String>{};
      void visit(SemanticsNode node) {
        final data = node.getSemanticsData();
        expect(data.identifier, isNot(contains('@')));
        for (final id in data.customSemanticsActionIds ?? const <int>[]) {
          moves.add(CustomSemanticsAction.getAction(id)!.label!);
        }
        node.visitChildren((child) {
          visit(child);
          return true;
        });
      }

      visit(tester.getSemantics(find.byType(AccountsSection)));
      expect(moves, isNotEmpty);
      semantics.dispose();
    },
  );
}
