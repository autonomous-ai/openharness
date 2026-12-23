/// Settings ▸ Accounts adds, signs in and removes an account, as the Desktop's page does (#5897), clicked through as a person
/// does. Fakes only: each computer's accounts service, and the in-app browser, which opens nothing.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/phone/settings_row.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/ws/ws_conn.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'accounts_list_fixture.dart';
import 'phone_edge/edge_fixture.dart' hide settle;
import 'viewer_app_fixture.dart';

/// Claude's page that ends on a code to paste: no redirect comes back to the phone, so nothing listens on it.
const _codePage =
    'https://claude.com/cai/oauth/authorize'
    '?client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e'
    '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback'
    '&state=made-up-state';
const Json _page = {
  'ok': true,
  'state': 'page',
  'url': _codePage,
  'codeUrl': _codePage,
};
const Json _done = {'ok': true, 'state': 'done'};

const _launcher = MethodChannel('plugins.flutter.io/url_launcher');

void main() {
  setUpAll(
    () => PackageInfo.setMockInitialValues(
      appName: 'Harness',
      packageName: 'ai.autonomous.harness',
      version: '1.2.3',
      buildNumber: '456',
      buildSignature: '',
    ),
  );

  /// What the in-app browser was asked to open.
  final opened = <String>[];
  setUp(() {
    opened.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(_launcher, (call) async {
          if (call.arguments case {'url': final String url}) opened.add(url);
          return true;
        });
  });
  tearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(_launcher, null),
  );

  /// Mac Studio: Claude Code's System default, Work and Account 3, which is signed out; Codex's System default and Cx.
  FakeAccounts studio() => FakeAccounts(
    {
      'claude': [
        accountJson('system', name: 'Own'),
        accountJson('work', number: 1, name: 'Work'),
        accountJson('third', number: 3, state: 'out'),
      ],
      'codex': [
        accountJson('codex-system', state: 'apiKey'),
        accountJson('cx', number: 1, name: 'Cx'),
      ],
    },
    newAgents: {'claude': 'work', 'codex': 'codex-system'},
  );

  /// Laptop: Claude Code's System default alone, signed out.
  FakeAccounts laptop() => FakeAccounts({
    'claude': [accountJson('l-system', key: 'key-other', state: 'out')],
  });

  /// A phone with `Mac Studio`, running [agents], and `Laptop` connected.
  Future<ViewerRig> phone(
    WidgetTester tester, {
    FakeAccounts? first,
    List<Json> agents = const [],
  }) async {
    setPhone(tester, largePhone);
    return (await tester.runAsync(() async {
      final rig = viewerApp();
      rig.api.onMachines = () async => [
        remoteMachine('m', name: 'Mac Studio'),
        remoteMachine('n', name: 'Laptop'),
      ];
      rig.conn('m').answers['agents_list'] = (_) => {'agents': agents};
      (first ?? studio()).serve(rig.conn('m'));
      laptop().serve(rig.conn('n'));
      await rig.app.bootstrap();
      await settle();
      for (final id in ['m', 'n']) {
        rig.app.connectionStatusForTest(id, ConnectionStatus.connected);
      }
      await settle();
      return rig;
    }))!;
  }

  Future<void> openAccounts(WidgetTester tester, AppNotifier app) async {
    await tester.pumpWidget(
      phoneApp(Scaffold(body: SettingsPage(notifier: app))),
    );
    await frames(tester);
    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
  }

  Future<void> close(WidgetTester tester, ViewerRig rig) async {
    await tester.pumpWidget(const SizedBox());
    rig.app.dispose();
    await tester.pump(const Duration(minutes: 1));
  }

  Finder on(String machineId, Finder finder) => find.descendant(
    of: find.byKey(ValueKey('accounts-$machineId')),
    matching: finder,
  );

  /// What is drawn under [engine]'s heading on [machineId], the heading too.
  Finder underEngine(String machineId, String engine, Finder finder) =>
      find.descendant(
        of: find.byKey(ValueKey('accounts-$machineId-$engine')),
        matching: finder,
      );

  Finder addAccount(String machineId, String engine) =>
      underEngine(machineId, engine, find.text('Add account'));

  Finder row(String machineId, String title) => on(machineId, find.text(title));

  Future<void> tapAndWait(WidgetTester tester, Finder finder) async {
    await tester.tap(finder);
    await frames(tester);
  }

  /// Every `engine_sign_in` that began a sign-in on [machineId].
  List<Json> starts(ViewerRig rig, String machineId) => [
    for (final each in rig.conn(machineId).payloadsOf('engine_sign_in'))
      if (each['start'] == true) each,
  ];

  testWidgets('Add account adds one on that computer and opens its sign-in', (
    tester,
  ) async {
    final service = studio()..signIns = [_page];
    final rig = await phone(tester, first: service);
    await openAccounts(tester, rig.app);
    await tapAndWait(tester, addAccount('m', 'claude'));

    expect(rig.conn('m').payloadsOf('accounts_add'), [
      {'engine': 'claude', 'creationId': isA<String>()},
    ]);
    expect(rig.conn('n').payloadsOf('accounts_add'), isEmpty);
    expect(find.text('Add Claude Code account · Mac Studio'), findsOneWidget);
    expect(starts(rig, 'm'), [
      {'operationId': isA<String>(), 'account': 'added-1', 'start': true},
    ]);
    expect(opened, [_codePage]);
    expect(find.text('Paste the code from the page'), findsOneWidget);

    await tester.enterText(find.byType(TextField), 'made-up-code');
    service.signIns = [_done];
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await frames(tester);
    expect(
      rig.conn('m').payloadsOf('engine_sign_in'),
      contains(containsPair('code', 'made-up-code')),
    );
    expect(find.text('Add Claude Code account · Mac Studio'), findsNothing);
    expect(row('m', 'Account 4'), findsOneWidget);
    await close(tester, rig);
  });

  testWidgets('Adding… holds the page; a second tap adds nothing', (
    tester,
  ) async {
    final service = studio()..signIns = [_page];
    final rig = await phone(tester, first: service);
    final held = Completer<Json>();
    rig.conn('m').answers['accounts_add'] = (_) => held.future;
    await openAccounts(tester, rig.app);

    // Two taps before the page has drawn again.
    await tester.tap(addAccount('m', 'claude'));
    await tester.tap(addAccount('m', 'claude'));
    await frames(tester);
    expect(underEngine('m', 'claude', find.text('Adding…')), findsOneWidget);

    // Nothing else on the page starts meanwhile.
    await tapAndWait(tester, find.text('Adding…'));
    await tapAndWait(tester, addAccount('m', 'codex'));
    await tapAndWait(tester, addAccount('n', 'claude'));
    await tapAndWait(tester, on('m', find.text('Sign in')));
    await tapAndWait(tester, row('m', 'Work'));
    expect(find.text('Rename'), findsNothing);
    expect(rig.conn('m').payloadsOf('accounts_add'), hasLength(1));
    expect(rig.conn('n').payloadsOf('accounts_add'), isEmpty);
    expect(rig.conn('m').payloadsOf('engine_sign_in'), isEmpty);

    held.complete(
      service.answerAdd(rig.conn('m').payloadsOf('accounts_add').single),
    );
    await frames(tester);
    expect(find.text('Add Claude Code account · Mac Studio'), findsOneWidget);
    expect(find.text('Adding…'), findsNothing);
    expect(starts(rig, 'm'), hasLength(1));

    await tapAndWait(tester, find.text('Cancel'));
    expect(find.text('Add Claude Code account · Mac Studio'), findsNothing);
    // The page is the person's again.
    await tapAndWait(tester, row('m', 'Work'));
    expect(find.text('Rename'), findsOneWidget);
    await close(tester, rig);
  });

  testWidgets('an add refused says why under its button', (tester) async {
    final service = studio()..onAdd = refusal('TOO_MANY');
    final rig = await phone(tester, first: service);
    await openAccounts(tester, rig.app);
    await tapAndWait(tester, addAccount('m', 'claude'));

    const line = 'Claude Code has 32 accounts already.';
    expect(underEngine('m', 'claude', find.text(line)), findsOneWidget);
    expect(find.text(line), findsOneWidget);
    expect(find.text('Add Claude Code account · Mac Studio'), findsNothing);
    expect(rig.conn('m').payloadsOf('engine_sign_in'), isEmpty);

    // The next press starts afresh, and its line goes.
    service.onAdd = null;
    await tapAndWait(tester, addAccount('m', 'claude'));
    expect(find.text(line), findsNothing);
    expect(find.text('Add Claude Code account · Mac Studio'), findsOneWidget);
    await close(tester, rig);
  });

  testWidgets('a signed-out account has Sign in, which opens its sign-in', (
    tester,
  ) async {
    final rig = await phone(tester);
    await openAccounts(tester, rig.app);
    // System default is signed in to on its computer alone: Laptop's has none.
    expect(on('m', find.text('Sign in')), findsOneWidget);
    expect(on('n', find.text('Sign in')), findsNothing);

    await tapAndWait(tester, on('m', find.text('Sign in')));
    expect(find.text('Sign in to Account 3 · Mac Studio'), findsOneWidget);
    expect(starts(rig, 'm'), [
      {'operationId': isA<String>(), 'account': 'third', 'start': true},
    ]);
    expect(rig.conn('m').payloadsOf('accounts_add'), isEmpty);
    await close(tester, rig);
  });

  testWidgets('a screen reader reaches Sign in on its own, and it signs in', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final rig = await phone(tester);
    await openAccounts(tester, rig.app);
    final button = tester.getSemantics(on('m', find.text('Sign in')));

    tester.binding.performSemanticsAction(
      SemanticsActionEvent(
        type: SemanticsAction.tap,
        nodeId: button.id,
        viewId: tester.view.viewId,
      ),
    );
    await frames(tester);
    expect(find.text('Rename'), findsNothing);
    expect(find.text('Sign in to Account 3 · Mac Studio'), findsOneWidget);
    expect(starts(rig, 'm'), [
      {'operationId': isA<String>(), 'account': 'third', 'start': true},
    ]);
    expect(button.getSemanticsData().label, 'Sign in');
    semantics.dispose();
    await close(tester, rig);
  });

  testWidgets('Sign in again: Codex asks first, and Cancel there signs nothing '
      'in', (tester) async {
    final rig = await phone(tester);
    await openAccounts(tester, rig.app);

    // Claude Code's starts at once.
    await tapAndWait(tester, row('m', 'Work'));
    await tapAndWait(tester, find.text('Sign in again'));
    expect(find.text('Sign in to Work · Mac Studio'), findsOneWidget);
    expect(starts(rig, 'm').single['account'], 'work');
    await tapAndWait(tester, find.text('Cancel'));

    await tapAndWait(tester, row('m', 'Cx'));
    await tapAndWait(tester, find.text('Sign in again'));
    expect(find.text('This signs Cx out until you finish.'), findsOneWidget);
    expect(
      find.descendant(
        of: find.byType(Dialog),
        matching: find.text('Mac Studio'),
      ),
      findsOneWidget,
    );
    await tapAndWait(tester, find.text('Cancel'));
    expect(find.text('This signs Cx out until you finish.'), findsNothing);
    expect(find.text('Sign in to Cx · Mac Studio'), findsNothing);
    expect(starts(rig, 'm'), hasLength(1));

    await tapAndWait(tester, row('m', 'Cx'));
    await tapAndWait(tester, find.text('Sign in again'));
    await tapAndWait(tester, find.widgetWithText(FilledButton, 'Sign in'));
    expect(find.text('Sign in to Cx · Mac Studio'), findsOneWidget);
    expect(starts(rig, 'm').last, {
      'operationId': isA<String>(),
      'account': 'cx',
      'start': true,
    });
    await close(tester, rig);
  });

  testWidgets('an account signed in on another computer only has Sign in to '
      'Team on Mac Studio, which adds it there and signs it in', (
    tester,
  ) async {
    final service = studio()
      ..notHere['claude'] = [
        {
          'key': 'team',
          'number': 2,
          'name': 'Team',
          'computers': ['n'],
        },
      ]
      ..signIns = [_page];
    final rig = await phone(tester, first: service);
    await openAccounts(tester, rig.app);
    final team = find.widgetWithText(
      SettingsRow,
      'Sign in to Team on Mac Studio',
    );
    expect(underEngine('m', 'claude', team), findsOneWidget);
    expect(on('n', find.textContaining('Team')), findsNothing);
    expect(rig.conn('m').payloadsOf('accounts_add'), isEmpty);

    await tapAndWait(
      tester,
      find.descendant(of: team, matching: find.text('Sign in')),
    );
    expect(rig.conn('m').payloadsOf('accounts_add'), [
      {'engine': 'claude', 'creationId': isA<String>()},
    ]);
    expect(rig.conn('n').payloadsOf('accounts_add'), isEmpty);
    expect(find.text('Sign in to Team · Mac Studio'), findsOneWidget);
    expect(starts(rig, 'm'), [
      {'operationId': isA<String>(), 'account': 'added-1', 'start': true},
    ]);
    expect(opened, [_codePage]);
    await close(tester, rig);
  });

  testWidgets('Sign in to Team on Mac Studio is the Desktop row, whole on a '
      'small phone at the largest text', (tester) async {
    final rig = await phone(
      tester,
      first: studio()
        ..notHere['claude'] = [
          {
            'key': 'team',
            'number': 2,
            'name': 'Team',
            'computers': ['n'],
          },
        ],
    );
    setPhone(tester, smallPhone);
    await tester.pumpWidget(
      phoneApp(
        textScale: textScales.last,
        Scaffold(body: SettingsPage(notifier: rig.app)),
      ),
    );
    await frames(tester);
    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
    final team = underEngine(
      'm',
      'claude',
      find.ancestor(
        of: find.widgetWithText(OutlinedButton, 'Sign in'),
        matching: find.byType(SettingsRow),
      ),
    ).last;
    await tester.ensureVisible(team);
    await frames(tester);
    final row = tester.widget<SettingsRow>(team);
    expect((row.title, row.detail), ('Team', 'Sign in to Team on Mac Studio'));
    for (final line in tester.renderObjectList<RenderParagraph>(
      find.descendant(of: team, matching: find.byType(RichText)),
    )) {
      expect(line.didExceedMaxLines, isFalse, reason: line.text.toPlainText());
    }
    await close(tester, rig);
  });

  testWidgets('a signed-out row reads whole on a small phone at the largest '
      'text', (tester) async {
    final rig = await phone(tester);
    setPhone(tester, smallPhone);
    await tester.pumpWidget(
      phoneApp(
        textScale: textScales.last,
        Scaffold(body: SettingsPage(notifier: rig.app)),
      ),
    );
    await frames(tester);
    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
    final third = on(
      'm',
      find.ancestor(
        of: find.widgetWithText(OutlinedButton, 'Sign in'),
        matching: find.byType(SettingsRow),
      ),
    );
    await tester.ensureVisible(third);
    await frames(tester);
    expect(tester.widget<SettingsRow>(third).title, 'Account 3');
    for (final line in tester.renderObjectList<RenderParagraph>(
      find.descendant(of: third, matching: find.byType(RichText)),
    )) {
      expect(line.didExceedMaxLines, isFalse, reason: line.text.toPlainText());
    }
    await close(tester, rig);
  });

  testWidgets('the footer is gone', (tester) async {
    final rig = await phone(tester);
    await openAccounts(tester, rig.app);
    await tester.drag(
      find.text('Mac Studio'),
      const Offset(0, -1200),
      warnIfMissed: false,
    );
    await frames(tester);
    expect(on('n', find.text('Claude Code')), findsOneWidget);
    expect(find.text('Add, sign in or remove on a computer.'), findsNothing);
    await close(tester, rig);
  });

  /// Mac Studio as [studio] has it, with Side added too: [made] by Harness, linked by the person, or by an older CLI that
  /// doesn't say.
  FakeAccounts withSide({String name = 'Side', bool? made}) => studio()
    ..engines['claude']!.add(
      accountJson('side', number: 2, name: name, made: made),
    );

  /// The question [title] asks, open.
  Finder question(String title) =>
      find.ancestor(of: find.text(title), matching: find.byType(Dialog));

  Finder removeButton() => find.widgetWithText(FilledButton, 'Remove');

  testWidgets('Remove… asks, says Removing… while it works, and the row goes', (
    tester,
  ) async {
    final service = withSide();
    final rig = await phone(tester, first: service);
    final held = Completer<Json>();
    rig.conn('m').answers['accounts_remove'] = (_) => held.future;
    await openAccounts(tester, rig.app);

    await tapAndWait(tester, row('m', 'Side'));
    await tapAndWait(tester, find.text('Remove…'));
    expect(question('Remove Side?'), findsOneWidget);
    expect(
      find.descendant(
        of: question('Remove Side?'),
        matching: find.text('Mac Studio'),
      ),
      findsOneWidget,
    );
    // An older CLI's row, which doesn't say whether Harness made its folder: taken as made.
    expect(
      find.descendant(
        of: question('Remove Side?'),
        matching: find.text(
          'Its folder and sign-in are deleted. Its conversations stay.',
        ),
      ),
      findsOneWidget,
    );
    expect(rig.conn('m').payloadsOf('accounts_remove'), isEmpty);

    await tapAndWait(tester, removeButton());
    expect(find.text('Removing…'), findsOneWidget);
    expect(find.text('Close'), findsOneWidget);
    expect(removeButton(), findsNothing);
    expect(rig.conn('m').payloadsOf('accounts_remove'), [
      {'id': 'side'},
    ]);

    held.complete(
      service.answerRemove(rig.conn('m').payloadsOf('accounts_remove').single),
    );
    await frames(tester);
    expect(question('Remove Side?'), findsNothing);
    expect(row('m', 'Side'), findsNothing);
    expect(row('m', 'Work'), findsOneWidget);
    expect(rig.conn('m').payloadsOf('accounts_remove'), hasLength(1));
    await close(tester, rig);
  });

  // What Remove does (#5896), in the Desktop's words: a folder Harness made is deleted, one the person linked keeps its
  // files.
  for (final (made, line) in [
    (true, 'Its folder and sign-in are deleted. Its conversations stay.'),
    (false, 'Its files stay.'),
  ]) {
    testWidgets(
      'Remove… of a folder ${made ? 'Harness made' : 'the person '
                'linked'} says what goes',
      (tester) async {
        final rig = await phone(tester, first: withSide(made: made));
        await openAccounts(tester, rig.app);
        await tapAndWait(tester, row('m', 'Side'));
        await tapAndWait(tester, find.text('Remove…'));
        expect(
          find.descendant(
            of: question('Remove Side?'),
            matching: find.text(line),
          ),
          findsOneWidget,
        );
        await tapAndWait(tester, find.text('Cancel'));
        expect(rig.conn('m').payloadsOf('accounts_remove'), isEmpty);
        await close(tester, rig);
      },
    );
  }

  testWidgets('one gone already is gone', (tester) async {
    final service = withSide();
    final rig = await phone(tester, first: service);
    await openAccounts(tester, rig.app);
    await tapAndWait(tester, row('m', 'Side'));
    await tapAndWait(tester, find.text('Remove…'));

    // Removed on the computer meanwhile: it refuses `NOT_FOUND`.
    service.engines['claude']!.removeWhere((each) => each['id'] == 'side');
    await tapAndWait(tester, removeButton());
    expect(rig.conn('m').payloadsOf('accounts_remove'), [
      {'id': 'side'},
    ]);
    expect(question('Remove Side?'), findsNothing);
    expect(row('m', 'Side'), findsNothing);
    await close(tester, rig);
  });

  testWidgets('a refusal stays in the question, counting its agents', (
    tester,
  ) async {
    final service = withSide()
      ..onRemove = const WsRequestFailure(
        responseType: 'result',
        code: 'IN_USE',
        payload: {
          'agents': ['a1', 'a2'],
        },
      );
    final rig = await phone(
      tester,
      first: service,
      agents: [agentJson('a1', name: 'Fix the login')],
    );
    await openAccounts(tester, rig.app);
    await tapAndWait(tester, row('m', 'Side'));
    await tapAndWait(tester, find.text('Remove…'));

    await tapAndWait(tester, removeButton());
    const inUse = 'Side is in use by 2 agents.';
    expect(
      find.descendant(of: question('Remove Side?'), matching: find.text(inUse)),
      findsOneWidget,
    );
    // The action is back, to press again.
    expect(removeButton(), findsOneWidget);
    expect(find.text('Removing…'), findsNothing);

    service.onRemove = refusal('SIGN_OUT_FAILED');
    await tapAndWait(tester, removeButton());
    expect(
      find.text('Side is still signed in, so it stays. Try again.'),
      findsOneWidget,
    );
    expect(find.text(inUse), findsNothing);
    expect(rig.conn('m').payloadsOf('accounts_remove'), hasLength(2));

    await tapAndWait(tester, find.text('Cancel'));
    expect(question('Remove Side?'), findsNothing);
    expect(row('m', 'Side'), findsOneWidget);
    await close(tester, rig);
  });

  // As the Desktop's Remove (#5895): its running agents go to System default, their background commands stopping; one that
  // can't go now is named with a Switch, and what stays in its folder is said under the rows.
  testWidgets('Remove held by an agent: Switch sends it to System default, '
      'then Remove goes and says what stays', (tester) async {
    final service = studio()
      ..engines['claude']!.add({
        ...accountJson('side', number: 2, name: 'Side'),
        'agents': ['a1'],
      })
      ..onRemove = const WsRequestFailure(
        responseType: 'result',
        code: 'AGENT_STAYS',
        payload: {
          'agents': [
            {'agentId': 'a1', 'why': 'draft'},
          ],
        },
      );
    final rig = await phone(
      tester,
      first: service,
      agents: [agentJson('a1', name: 'Fix the login')],
    );
    rig.conn('m').answers['accounts_switch'] = (_) => {'state': 'moving'};
    await openAccounts(tester, rig.app);
    await tapAndWait(tester, row('m', 'Side'));
    await tapAndWait(tester, find.text('Remove…'));
    expect(
      find.text(
        'Its folder and sign-in are deleted. Its conversations stay. '
        'Background commands stop; each agent is told to start them again.',
      ),
      findsOneWidget,
    );

    await tapAndWait(tester, removeButton());
    Finder inQuestion(Finder finder) =>
        find.descendant(of: question('Remove Side?'), matching: finder);
    expect(inQuestion(find.text('Side is in use by 1 agent.')), findsOneWidget);
    expect(
      inQuestion(find.text('Fix the login: Send or clear your text first.')),
      findsOneWidget,
    );
    expect(rig.conn('m').payloadsOf('accounts_switch'), isEmpty);

    await tapAndWait(tester, inQuestion(find.text('Switch')));
    expect(rig.conn('m').payloadsOf('accounts_switch'), [
      {'agentId': 'a1', 'to': 'system'},
    ]);
    expect(inQuestion(find.text('Switching…')), findsOneWidget);

    // It went: Remove goes, and a stopped agent's conversation that couldn't go stays in its folder.
    service.onRemove = null;
    rig.conn('m').answers['accounts_remove'] = (payload) => {
      ...service.answerRemove(payload),
      'stays': [
        {'agentId': 'a2'},
      ],
    };
    await tapAndWait(tester, removeButton());
    expect(question('Remove Side?'), findsNothing);
    expect(row('m', 'Side'), findsNothing);
    expect(
      underEngine(
        'm',
        'claude',
        find.text("1 conversation stays in Side's folder."),
      ),
      findsOneWidget,
    );
    await close(tester, rig);
  });

  // Harness 0.7.85 says nothing of its Codex agents switching, and would copy the conversation (#5982): Switch sends
  // nothing there, and says to update Harness on that computer.
  testWidgets(
    "Remove held by a Codex agent, where its computer doesn't say Codex agents switch: Switch says to update Harness",
    (tester) async {
      final service = studio()
        ..switchesAgents = false
        ..engines['codex']![1] = {
          ...accountJson('cx', number: 1, name: 'Cx'),
          'agents': ['a1'],
        }
        ..onRemove = const WsRequestFailure(
          responseType: 'result',
          code: 'AGENT_STAYS',
          payload: {
            'agents': [
              {'agentId': 'a1', 'why': 'draft'},
            ],
          },
        );
      final rig = await phone(
        tester,
        first: service,
        agents: [agentJson('a1', name: 'Fix the login', engine: 'codex')],
      );
      await openAccounts(tester, rig.app);
      await tapAndWait(tester, row('m', 'Cx'));
      await tapAndWait(tester, find.text('Remove…'));
      await tapAndWait(tester, removeButton());
      Finder inQuestion(Finder finder) =>
          find.descendant(of: question('Remove Cx?'), matching: finder);
      await tapAndWait(tester, inQuestion(find.text('Switch')));
      expect(rig.conn('m').payloadsOf('accounts_switch'), isEmpty);
      expect(
        inQuestion(find.text('Update Harness on Mac Studio.')),
        findsOneWidget,
      );
      await close(tester, rig);
    },
  );

  testWidgets('the question holds a 64-character name at the largest text', (
    tester,
  ) async {
    final name = longName.substring(0, 64);
    final rig = await phone(tester, first: withSide(name: name));
    for (final screen in phones.values) {
      setPhone(tester, screen);
      final errors = await collectErrors(() async {
        await tester.pumpWidget(
          phoneApp(
            textScale: textScales.last,
            Scaffold(body: SettingsPage(notifier: rig.app)),
          ),
        );
        await frames(tester);
        await tapInView(tester, find.text('Accounts'));
        await frames(tester);
        await tapInView(tester, row('m', name));
        await frames(tester);
        await tapInView(tester, find.text('Remove…'));
        await frames(tester);
      });
      expect(errors, isEmpty, reason: '$screen');
      final title = find.descendant(
        of: find.byType(Dialog),
        matching: find.text('Remove $name?'),
      );
      expect(title, findsOneWidget, reason: '$screen');
      expect(
        tester.renderObject<RenderParagraph>(title).didExceedMaxLines,
        isFalse,
        reason: '$screen',
      );
      await tester.pumpWidget(const SizedBox());
      await frames(tester);
    }
    await close(tester, rig);
  });
}
