import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderParagraph;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agents_page.dart';
import 'package:harness_mobile/phone/machine_profile_picker.dart';
import 'package:harness_mobile/phone/machines_tab.dart';
import 'package:harness_mobile/phone/phone_status.dart';
import 'package:harness_mobile/phone/terminal_title.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart' show LinkAsk;

/// One computer, one name for its state, on every phone screen: "offline" (the desktop's word) and
/// "locked" (the phone's Unlock), never "asleep" on one screen and "Offline" on the next, or
/// "locked" here and "Needs its password" there.
void main() {
  Machine machine(String id) =>
      Machine(machineId: id, authMode: MachineAuthMode.remote, name: id);

  void locked(MachineState state) {
    state
      ..nodeOnline = true
      ..needsLink = true;
  }

  void offline(MachineState state) {
    state.nodeOnline = false;
  }

  /// An account whose computers are [states], in that order, each set up by its function.
  AppNotifier appWith(Map<String, void Function(MachineState)> states) {
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
    );
    addTearDown(app.dispose);
    app.machines = [for (final id in states.keys) machine(id)];
    for (final MapEntry(key: id, value: prepare) in states.entries) {
      prepare(app.machineStates[id] = MachineState(machine(id)));
    }
    return app;
  }

  Finder anyText(String text) => find.textContaining(text, findRichText: true);

  test('one word per state, from one place', () {
    expect(phoneMachineWord(PhoneMachineStatus.offline), 'offline');
    expect(phoneMachineWord(PhoneMachineStatus.needsPassword), 'locked');
    expect(phoneMachineWord(PhoneMachineStatus.connecting), 'connecting');
    expect(phoneMachineWord(PhoneMachineStatus.ready), 'ready');
  });

  test(
    'the New form and a computer\'s page say the same words, capitalised',
    () {
      MachineState stateOf(void Function(MachineState) prepare) {
        final state = MachineState(machine('m'));
        prepare(state);
        return state;
      }

      expect(phoneMachineSummary(stateOf(offline)).label, 'Offline');
      expect(phoneMachineSummary(stateOf(locked)).label, 'Locked');
      expect(
        phoneMachineSummary(stateOf((s) => s.nodeOnline = true)).label,
        'Connecting…',
      );
    },
  );

  testWidgets('Computers: a locked and an offline computer, each in its word', (
    tester,
  ) async {
    final app = appWith({'studio': locked, 'mini': offline});
    await tester.pumpWidget(MaterialApp(home: MachinesTab(notifier: app)));

    expect(find.text('locked', findRichText: true), findsOneWidget);
    expect(find.text('tap to see why'), findsOneWidget);
    expect(find.text('offline', findRichText: true), findsOneWidget);
    expect(find.text('turn it on, or run harness start there'), findsOneWidget);
    expect(anyText('asleep'), findsNothing);
  });

  testWidgets(
    'Computers: one that needs a new sign-in says so, in a run of locked ones too',
    (tester) async {
      void held(MachineState s) {
        locked(s);
        s.linkAsk = LinkAsk.setUpAgain;
      }

      await tester.pumpWidget(
        MaterialApp(home: MachinesTab(notifier: appWith({'studio': held}))),
      );
      expect(find.text('studio needs a new sign-in'), findsOneWidget);

      await tester.pumpWidget(
        MaterialApp(
          home: MachinesTab(
            key: UniqueKey(),
            notifier: appWith({'studio': held, 'mini': locked}),
          ),
        ),
      );
      expect(
        find.text('locked · tap one to see why', findRichText: true),
        findsOneWidget,
      );
      expect(find.text('studio needs a new sign-in'), findsOneWidget);
      expect(find.text('tap to see why'), findsNothing);
    },
  );

  testWidgets(
    'Computers: one removed from the account says so, off or not, and its page removes it',
    (tester) async {
      const said =
          'studio was removed from your account. Sign in to Harness on it again, or remove it here.';
      void removed(MachineState s) {
        s
          ..needsLink = true
          ..linkAsk = LinkAsk.removed;
      }

      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = const Size(320, 568);
      addTearDown(tester.view.reset);
      for (final (off, others) in [(true, 0), (true, 1), (false, 1)]) {
        final app = appWith({
          'studio': (s) {
            removed(s);
            s.nodeOnline = !off;
          },
          for (var i = 0; i < others; i++) ...{
            'mini$i': offline,
            'loft$i': locked,
          },
        });
        await tester.pumpWidget(
          MaterialApp(
            key: UniqueKey(),
            builder: (context, page) => MediaQuery.withClampedTextScaling(
              minScaleFactor: off ? 1 : 2,
              child: page!,
            ),
            home: MachinesTab(notifier: app),
          ),
        );
        final line = tester.renderObject<RenderParagraph>(find.text(said));
        expect(line.didExceedMaxLines, isFalse);
        await tester.tap(find.text('studio'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Unlock…'));
        await tester.pumpAndSettle();
        expect(find.text(said), findsOneWidget);
        await tester.scrollUntilVisible(
          find.byKey(const ValueKey('unlock-remove')),
          100,
          scrollable: find.byType(Scrollable).last,
        );
        expect(find.byKey(const ValueKey('unlock-scan')), findsNothing);
      }
    },
  );

  testWidgets('Computers: one on its way out says only that', (tester) async {
    final app = _Removing();
    addTearDown(app.dispose);
    app.machines = [machine('studio')];
    app.machineStates['studio'] = MachineState(machine('studio'))
      ..nodeOnline = false
      ..needsLink = true
      ..linkAsk = LinkAsk.removed;
    await tester.pumpWidget(MaterialApp(home: MachinesTab(notifier: app)));
    expect(find.text('removing…'), findsOneWidget);
    expect(anyText('was removed'), findsNothing);
  });

  testWidgets(
    'Computers: one that is off and only held back, or not known to be removed, is offline',
    (tester) async {
      for (final ask in [null, ...LinkAsk.values]) {
        if (ask == LinkAsk.removed) continue;
        final app = appWith({
          'studio': (s) => s
            ..nodeOnline = false
            ..needsLink = true
            ..linkAsk = ask,
        });
        await tester.pumpWidget(
          MaterialApp(
            home: MachinesTab(key: UniqueKey(), notifier: app),
          ),
        );
        expect(
          find.text('turn it on, or run harness start there'),
          findsOneWidget,
          reason: '$ask',
        );
      }
    },
  );

  testWidgets('Computers: a run of offline computers is named once, over it', (
    tester,
  ) async {
    final app = appWith({'studio': offline, 'mini': offline});
    await tester.pumpWidget(MaterialApp(home: MachinesTab(notifier: app)));

    expect(
      find.text(
        'offline · turn them on, or run harness start there',
        findRichText: true,
      ),
      findsOneWidget,
    );
    expect(anyText('asleep'), findsNothing);
  });

  testWidgets('Settings ▸ Profile: Computers\' words', (tester) async {
    final app = appWith({'studio': locked, 'mini': offline});
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => showMachineProfilePicker(context, app),
              child: const Text('profile'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('profile'));
    await tester.pumpAndSettle();

    expect(find.text('Show tabs from'), findsOneWidget);
    expect(find.text('locked'), findsOneWidget);
    expect(find.text('offline'), findsOneWidget);
    expect(anyText('asleep'), findsNothing);
  });

  testWidgets('a computer\'s own page: Offline, or Locked, in its header', (
    tester,
  ) async {
    final app = appWith({'studio': locked, 'mini': offline});
    await tester.pumpWidget(
      MaterialApp(
        home: AgentsPage(notifier: app, machineId: 'mini'),
      ),
    );
    expect(find.text('Offline'), findsOneWidget);

    await tester.pumpWidget(
      MaterialApp(
        home: AgentsPage(notifier: app, machineId: 'studio'),
      ),
    );
    expect(find.text('Locked'), findsOneWidget);
    // Why, and what to do, where its harnesses would be.
    expect(
      find.text(
        'Can’t reach studio yet. Check that it is signed in to your account.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('unlinking from its page says what links it again', (
    tester,
  ) async {
    final app = appWith({'studio': (s) => s.nodeOnline = true});
    await tester.pumpWidget(
      MaterialApp(
        home: AgentsPage(notifier: app, machineId: 'studio'),
      ),
    );
    await tester.tap(find.byTooltip('Machine actions'));
    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
    await tester.tap(find.text('Unlink this phone…'));
    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
    expect(find.text('Unlink studio?'), findsOneWidget);
    expect(
      anyText(
        'This phone can\'t open its harnesses until you scan its code again.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('a harness whose computer is away: "computer offline"', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TerminalTitle(
            name: 'fix-login',
            onTap: () {},
            onFind: () {},
            away: true,
          ),
        ),
      ),
    );
    expect(find.text('computer offline'), findsOneWidget);
    expect(anyText('asleep'), findsNothing);
  });
}

class _Removing extends AppNotifier {
  _Removing()
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
      );

  @override
  bool machineRemoving(String machineId) => true;
}
