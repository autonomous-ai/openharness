/// Settings ▸ Accounts adds an account and signs one in, as the Desktop's page does (#5897), clicked through as a person
/// does. Fakes only: each computer's accounts service, and the in-app browser, which opens nothing.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/state/app_state.dart';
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

  /// A phone with `Mac Studio` and `Laptop` connected.
  Future<ViewerRig> phone(WidgetTester tester, {FakeAccounts? first}) async {
    setPhone(tester, largePhone);
    return (await tester.runAsync(() async {
      final rig = viewerApp();
      rig.api.onMachines = () async => [
        remoteMachine('m', name: 'Mac Studio'),
        remoteMachine('n', name: 'Laptop'),
      ];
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
}
