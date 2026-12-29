import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart' show ChatComposer;
import 'package:harness_mobile/chat/chat_run.dart' show ChatRunRow;
import 'package:harness_mobile/chat/chat_view.dart'
    show ChatTranscriptView, TypingDots;
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/demo/sample_mode.dart';
import 'package:harness_mobile/demo/sample_screen.dart' show SayEntry;
import 'package:harness_mobile/phone/agent_home.dart';
import 'package:harness_mobile/phone/phone_shell.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/phone/tty_controls.dart' show TtyBackButton;
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart' as grid;
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/sent_messages.dart';
import 'package:harness_mobile/terminal/terminal_prompt_zone.dart';
import 'package:xterm/xterm.dart'
    show CellOffset, TerminalView, TerminalViewState;

import 'phone_edge/edge_fixture.dart'
    show EdgeConn, edgeAgent, edgeApp, edgeVoice;
import 'viewer_app_fixture.dart' show viewerApp;

import 'voice_fakes.dart';

const _studio = 'sample-studio';

/// Sample mode, walked as somebody trying the app for the first time would: it opens on a
/// harness at work, Find lists the rest, a message gets an answer, the question gets answered,
/// New makes another harness — and leaving takes all of it away.
void main() {
  Future<void> settle(WidgetTester tester, Duration total) async {
    const step = Duration(milliseconds: 100);
    for (var spent = Duration.zero; spent < total; spent += step) {
      await tester.pump(step);
    }
  }

  /// Opens the sample as Try a sample does; on [runtime] when one is given, so a test can read its
  /// harnesses' scripts.
  Future<AppNotifier> openSample(
    WidgetTester tester, {
    SampleRuntime? runtime,
  }) async {
    tester.view.physicalSize = const Size(1170, 2532);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: TextButton(
                onPressed: () => runtime == null
                    ? openSampleMode(context)
                    : Navigator.of(context, rootNavigator: true).push(
                        MaterialPageRoute<String>(
                          fullscreenDialog: true,
                          builder: (_) => SampleModeScreen(runtime: runtime),
                        ),
                      ),
                child: const Text('Try a sample'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Try a sample'));
    await settle(tester, const Duration(seconds: 2));
    // It opens on its sessions to pick from, as a new phone does: the working one is picked.
    expect(find.text('Try a sample\nharness'), findsOneWidget);
    await tester.tap(find.text('fix-login', findRichText: true).first);
    await settle(tester, const Duration(seconds: 2));
    return tester.widget<PhoneShell>(find.byType(PhoneShell)).notifier;
  }

  /// Everything in the agent's terminal, scrollback included — as one line, so a sentence the
  /// pane wrapped still reads as the sentence.
  String screenOf(AppNotifier notifier, String agentId, [String? machineId]) {
    final session = notifier
        .paneOfAgent(machineId ?? _studio, agentId)
        ?.session;
    if (session == null) return '';
    final lines = session.terminal.buffer.lines;
    return [for (var i = 0; i < lines.length; i++) lines[i].toString()]
        .join('\n')
        .replaceAll(RegExp(r'\s*\n\s*'), ' ');
  }

  /// Puts [agentId] on screen the way Find does — through the shell.
  Future<void> open(
    WidgetTester tester,
    String agentId, [
    String machineId = _studio,
  ]) async {
    PhoneShellScope.maybeOf(tester.element(find.byType(AgentHome)))!
        .onOpenAgent(machineId, agentId);
    await settle(tester, const Duration(seconds: 2));
  }

  /// [text] anywhere in the open chat.
  Finder inChat(String text) => find.descendant(
    of: find.byType(ChatTranscriptView),
    matching: find.textContaining(text, findRichText: true),
  );

  /// [text] typed into the chat's message box and sent with its Send, as a person does.
  Future<void> sendInChat(WidgetTester tester, String text) async {
    await tester.enterText(
      find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byType(TextField),
      ),
      text,
    );
    await tester.pump();
    await tester.tap(
      find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byTooltip('Send'),
      ),
    );
    await tester.pump();
  }

  /// Settings ▸ Chat UI's switch, flipped as a person does: through the title's menu, scrolled to.
  Future<void> flipChatUi(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(find.text('Settings'));
    await settle(tester, const Duration(seconds: 1));
    // Scrolled to the caption under it, which every Settings has, so a missing row fails here.
    await tester.scrollUntilVisible(
      find.text('voice'),
      200,
      scrollable: find.byType(Scrollable).last,
    );
    expect(find.text('chat ui'), findsOneWidget);
    await tester.tap(find.text('Open agents in Chat UI'));
    await settle(tester, const Duration(milliseconds: 500));
  }

  /// Takes the app down. No clock is run out after it: taking the sample down cancels every
  /// timer it started, and the framework fails the test if one is left pending.
  Future<void> closeDown(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  }

  testWidgets('opens on the working harness, and it keeps working', (
    tester,
  ) async {
    final notifier = await openSample(tester);

    expect(
      screenOf(notifier, 'sample-fix-login'),
      contains('Read(src/auth/session.ts)'),
      reason: 'the terminal shows the session so far',
    );
    expect(notifier.agentIsProcessing(_studio, 'sample-fix-login'), isTrue);
    expect(find.text('Sample'), findsOneWidget);
    final dot = find.byKey(const ValueKey('sample-guide-dot'));
    final dotBefore = tester.getRect(dot);
    // The dot and its words stand centred over the mic, as the mic is centred.
    final words = find.descendant(
      of: find.ancestor(of: dot, matching: find.byType(Row)).first,
      matching: find.byType(Text),
    );
    expect(
      (dotBefore.left + tester.getRect(words).right) / 2,
      moreOrLessEquals(tester.getCenter(find.byType(VoiceMicCore)).dx),
    );
    await settle(tester, const Duration(seconds: 6));
    expect(
      tester.getRect(dot),
      dotBefore,
      reason: 'attention cue must not drift',
    );
    expect(
      screenOf(notifier, 'sample-fix-login'),
      contains('ensureSession'),
      reason: 'new output streams in while it works',
    );
    await closeDown(tester);
  });

  testWidgets('Find lists every harness, and the question is waiting', (
    tester,
  ) async {
    final notifier = await openSample(tester);

    await tester.dragFrom(
      tester.getCenter(find.byType(TerminalPage).first) - const Offset(120, 0),
      const Offset(300, 0),
    );
    await settle(tester, const Duration(milliseconds: 600));
    for (final name in [
      'fix-login',
      'api-tests',
      'docs-site',
      'refactor-db',
      'mobile-ui',
    ]) {
      expect(
        find.textContaining(name, findRichText: true),
        findsWidgets,
        reason: '$name is in Find',
      );
    }
    expect(
      notifier.questionFor(_studio, 'sample-refactor-db')?.prompt,
      startsWith('Approve Bash command: '),
    );
    await closeDown(tester);
  });

  testWidgets("words typed in the sample never reach a real agent's box, nor "
      'the other way', (tester) async {
    final real = viewerApp().app;
    addTearDown(real.dispose);
    final sample = await openSample(tester);
    for (final (typedIn, other) in [(sample, real), (real, sample)]) {
      final field = TextEditingController();
      final box = SentBox(typedIn.sentMessages, field)
        ..follow(_studio, 'sample-fix-login');
      field.text = 'half a thought';
      expect(other.sentMessages.box(_studio, 'sample-fix-login'), isEmpty);
      field.clear();
      box.dispose();
      field.dispose();
    }
    await closeDown(tester);
  });

  /// Whether a tap on [agentId]'s prompt line raises the keyboard: the line its box starts the
  /// prompt on (`> `, Claude Code) or its composer (`› `, Codex), the newest one on screen.
  bool promptTapRaises(AppNotifier notifier, String machineId, String agentId) {
    final buffer = notifier
        .paneOfAgent(machineId, agentId)!
        .session!
        .terminal
        .buffer;
    final prompt = RegExp(r'^(?:│ > |› )');
    for (var row = buffer.height - 1; row >= 0; row--) {
      if (prompt.hasMatch(buffer.lines[row].toString())) {
        return isPromptTap(buffer, row);
      }
    }
    fail('$agentId shows no prompt line');
  }

  // A tap on the prompt box is how a phone raises the keyboard (#6226): the sample left its cursor
  // two rows under the box, where the app looks for a real agent's, so only the row below it did.
  testWidgets(
    'a tap on every sample harness\'s prompt box raises the keyboard',
    (tester) async {
      final notifier = await openSample(tester);
      for (final (machine, agent) in const [
        (_studio, 'sample-fix-login'),
        (_studio, 'sample-api-tests'),
        ('sample-laptop', 'sample-docs-site'),
        ('sample-laptop', 'sample-mobile-ui'),
      ]) {
        await open(tester, agent, machine);
        expect(
          promptTapRaises(notifier, machine, agent),
          isTrue,
          reason: agent,
        );
      }
      // After an answer, and after a sent message.
      await open(tester, 'sample-refactor-db');
      tester.semantics.tap(find.semantics.byLabel(RegExp('^Answer 1 ')));
      await settle(tester, const Duration(seconds: 12));
      expect(promptTapRaises(notifier, _studio, 'sample-refactor-db'), isTrue);
      await open(tester, 'sample-docs-site', 'sample-laptop');
      final session = notifier
          .paneOfAgent('sample-laptop', 'sample-docs-site')!
          .session!;
      expect(await session.sendComposerText('add a search box'), isTrue);
      await settle(tester, const Duration(seconds: 8));
      expect(
        promptTapRaises(notifier, 'sample-laptop', 'sample-docs-site'),
        isTrue,
      );
      await closeDown(tester);
    },
  );

  /// Starts a harness of one's own the way a person does: New at Find's foot (Find is a swipe right
  /// from the terminal), a project, and a first task typed into New's task field, with Start.
  Future<void> startOwn(WidgetTester tester) async {
    await tester.dragFrom(
      tester.getCenter(find.byType(TerminalPage).first) - const Offset(120, 0),
      const Offset(300, 0),
    );
    await settle(tester, const Duration(milliseconds: 600));
    await tester.tap(find.byKey(const ValueKey('find-new-harness')));
    await settle(tester, const Duration(seconds: 1));
    await tester.tap(find.text('project'));
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(
      find.textContaining('studio:~/code/web', findRichText: true),
    );
    await settle(tester, const Duration(milliseconds: 500));
    await tester.enterText(find.byType(TextField), 'fix the flaky test');
    await tester.tap(find.text('Start'));
    await settle(tester, const Duration(seconds: 3));
  }

  testWidgets('text sent to a harness gets a reply in its terminal', (
    tester,
  ) async {
    final notifier = await openSample(tester);
    await open(tester, 'sample-docs-site', 'sample-laptop');
    final session = notifier
        .paneOfAgent('sample-laptop', 'sample-docs-site')!
        .session!;

    expect(await session.sendComposerText('add a search box'), isTrue);
    await settle(tester, const Duration(seconds: 8));

    final screen = screenOf(notifier, 'sample-docs-site', 'sample-laptop');
    expect(screen, contains('> add a search box'));
    // Says what it is on, in its own words — never the request said back.
    expect(screen, contains('⏺ Building'));
    expect(screen, isNot(contains('On it — add a search box')));
    expect(screen, contains('Update(src/components/Header.astro)'));
    expect(screen, contains('Done —'));
    await closeDown(tester);
  });

  testWidgets('a voice take is heard and answered', (tester) async {
    final notifier = await openSample(tester);
    await open(tester, 'sample-mobile-ui', 'sample-laptop');

    await tester.tap(find.byType(VoiceMicCore));
    await settle(tester, const Duration(milliseconds: 800));
    await tester.tap(find.byType(VoiceMicCore));
    await settle(tester, const Duration(seconds: 12));

    final screen = screenOf(notifier, 'sample-mobile-ui', 'sample-laptop');
    expect(screen, contains('› run the tests and fix whatever fails'));
    expect(screen, contains('• Running the tests first.'));
    expect(screen, isNot(contains('On it — run the tests')));
    expect(screen, contains('Ran flutter test'));
    await closeDown(tester);
  });

  testWidgets('answering the question closes it and the harness goes on', (
    tester,
  ) async {
    final notifier = await openSample(tester);
    await open(tester, 'sample-refactor-db');

    expect(screenOf(notifier, 'sample-refactor-db'), contains('❯ 1. Yes'));
    // Pressed where it is read: each answer is a band over its own lines, a button to a screen
    // reader as well — there are no answer keys beside the mic.
    tester.semantics.tap(find.semantics.byLabel(RegExp('^Answer 1 ')));
    await settle(tester, const Duration(seconds: 12));

    final screen = screenOf(notifier, 'sample-refactor-db');
    expect(screen, contains('COMMIT'));
    expect(screen, contains('Migration applied'));
    expect(notifier.questionFor(_studio, 'sample-refactor-db'), isNull);
    await closeDown(tester);
  });

  testWidgets('answering No closes the question and asks what to do instead', (
    tester,
  ) async {
    final runtime = SampleRuntime();
    final harness = runtime.harnessOf(_studio, 'sample-refactor-db')!;
    expect(harness.asking, isTrue);

    harness.keys('3');
    expect(runtime.notifier.questionFor(_studio, 'sample-refactor-db'), isNull);
    await tester.pump(const Duration(seconds: 3));

    expect(
      harness.transcript.whereType<SayEntry>().last.text,
      contains('What should I do instead?'),
    );
    expect(harness.working, isFalse);
    runtime.dispose();
  });

  testWidgets('New makes a harness, and one with a first task works on it', (
    tester,
  ) async {
    final notifier = await openSample(tester);
    await startOwn(tester);

    final made = notifier
        .stateOf(_studio)!
        .agents
        .where((agent) => agent.id.startsWith('sample-new-'))
        .single;
    expect(notifier.focusedPane?.agentId, made.id, reason: 'it opens');
    expect(screenOf(notifier, made.id), contains('Welcome to Claude Code'));

    // A first task: what `createAgent` sends with one.
    final reply = await notifier.connectionForTest!(_studio).request(
      'agent_create',
      payload: {
        'engine': 'codex',
        'cwd': '~/code/api',
        'creationId': 'first-task',
        'prompt': 'add rate limiting to the login route',
      },
    );
    final id = (reply['agent'] as Map)['id'] as String;
    await tester.pump();
    expect(
      notifier.stateOf(_studio)!.agents.map((agent) => agent.id),
      contains(id),
      reason: 'every app hears about the new harness',
    );
    await open(tester, id);
    await settle(tester, const Duration(seconds: 6));
    final screen = screenOf(notifier, id);
    expect(screen, contains('› add rate limiting to the login route'));
    expect(screen, contains('• Building'));
    expect(screen, isNot(contains('On it — add rate limiting')));
    await closeDown(tester);
  });

  testWidgets("the closing card names one's own harness", (tester) async {
    await openSample(tester);
    // New the way startOwn walks it, with no first task typed.
    await tester.dragFrom(
      tester.getCenter(find.byType(TerminalPage).first) - const Offset(120, 0),
      const Offset(300, 0),
    );
    await settle(tester, const Duration(milliseconds: 600));
    await tester.tap(find.byKey(const ValueKey('find-new-harness')));
    await settle(tester, const Duration(seconds: 1));
    await tester.tap(find.text('project'));
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(
      find.textContaining('studio:~/code/web', findRichText: true),
    );
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(find.text('Start'));
    await settle(tester, const Duration(seconds: 3));
    // The card comes a while after one's own harness is running.
    await settle(tester, const Duration(seconds: 10));

    expect(find.text('✓ started your own'), findsOneWidget);
    expect(find.textContaining('Untitled Pane'), findsNothing);
    await closeDown(tester);
  });

  /// A tap on the prompt line of the terminal on screen, where the terminal draws it: how a phone
  /// raises the keyboard there (see [promptTapRaises]).
  Future<void> tapTerminalPrompt(WidgetTester tester) async {
    final notifier = tester
        .widget<PhoneShell>(find.byType(PhoneShell))
        .notifier;
    final terminal = notifier.focusedPane!.session!.terminal;
    final view = tester.state<TerminalViewState>(
      find.byWidgetPredicate(
        (widget) => widget is TerminalView && widget.terminal == terminal,
      ),
    );
    final render = view.renderTerminal;
    final lines = view.widget.terminal.buffer.lines;
    final prompt = RegExp(r'^(?:│ > |› )');
    var row = lines.length - 1;
    while (row >= 0 && !prompt.hasMatch(lines[row].toString())) {
      row--;
    }
    expect(row, isNot(-1), reason: 'the terminal shows a prompt line');
    final cell = render.getOffset(CellOffset(4, row));
    await tester.tapAt(
      render.localToGlobal(
        cell + Offset(render.cellSize.width / 2, render.lineHeight / 2),
      ),
    );
    await tester.pump();
  }

  testWidgets('the keyboard goes down when the closing card comes', (
    tester,
  ) async {
    await openSample(tester);
    await startOwn(tester);
    await tapTerminalPrompt(tester);
    expect(tester.testTextInput.isVisible, isTrue);

    await settle(tester, const Duration(seconds: 10));

    expect(find.text('That’s Harness.'), findsOneWidget);
    expect(tester.testTextInput.isVisible, isFalse);
    await closeDown(tester);
  });

  // The card's page can be under another one as its time comes: the keyboard of a form opened
  // over it is that form's, and stays up.
  testWidgets('the closing card leaves the keyboard of a page over it', (
    tester,
  ) async {
    await openSample(tester);
    await startOwn(tester);
    // New again, over one's own harness, before its card comes.
    await tester.dragFrom(
      tester.getCenter(find.byType(TerminalPage).first) - const Offset(120, 0),
      const Offset(300, 0),
    );
    await settle(tester, const Duration(milliseconds: 600));
    await tester.tap(find.byKey(const ValueKey('find-new-harness')));
    await settle(tester, const Duration(seconds: 1));
    await tester.enterText(find.byType(TextField), 'add a test');
    expect(tester.testTextInput.isVisible, isTrue);

    await settle(tester, const Duration(seconds: 10));

    expect(find.text('Start'), findsOneWidget, reason: 'New is still open');
    expect(tester.testTextInput.isVisible, isTrue);
    await closeDown(tester);
  });

  // A dialog is pushed on the root navigator, so the page under it is still its route's current
  // one: the dialog's keyboard stays up all the same.
  testWidgets('the closing card leaves the keyboard of a dialog over it', (
    tester,
  ) async {
    await openSample(tester);
    await startOwn(tester);
    await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(find.text('Rename'));
    await settle(tester, const Duration(milliseconds: 500));
    await tester.enterText(find.byType(TextField).last, 'flaky-test');
    expect(tester.testTextInput.isVisible, isTrue);

    await settle(tester, const Duration(seconds: 10));

    expect(find.text('That’s Harness.'), findsOneWidget);
    expect(
      find.widgetWithText(TextField, 'flaky-test'),
      findsOneWidget,
      reason: 'Rename is still open',
    );
    expect(tester.testTextInput.isVisible, isTrue);
    await closeDown(tester);
  });

  // The card is the way from the sample to one's own computer, so it comes over a chat too: the
  // same one rule as in the terminal, a message half typed in the box not holding it back.
  testWidgets(
    'in chat, the closing card comes once, and the keyboard goes down',
    (tester) async {
      chatViewStore.storageForTest = MemoryKeyValueStore();
      await chatViewStore.setChatByDefault(true);
      addTearDown(() => chatViewStore.setChatByDefault(false));
      await openSample(tester);
      // fix-login's chat takes startOwn's swipe as a text selection; mobile-ui's does not.
      await open(tester, 'sample-mobile-ui', 'sample-laptop');
      await startOwn(tester);
      expect(find.byType(ChatTranscriptView), findsOneWidget);
      final box = find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byType(TextField),
      );
      await tester.tap(box);
      await tester.enterText(box, 'and the');
      await tester.pump();
      expect(tester.testTextInput.isVisible, isTrue);

      await settle(tester, const Duration(seconds: 10));

      expect(find.text('That’s Harness.'), findsOneWidget);
      expect(tester.testTextInput.isVisible, isFalse);
      await tester.tap(find.text('Keep playing'));
      await settle(tester, const Duration(seconds: 10));
      expect(find.text('That’s Harness.'), findsNothing, reason: 'once');
      await closeDown(tester);
    },
  );

  // Its line above the mic is not drawn while the keyboard is up; the card does not wait for it.
  testWidgets(
    'the closing card comes when the keyboard is up as one\'s own starts',
    (tester) async {
      await openSample(tester);
      // startOwn's walk, with the keyboard up from the task typed into New until the card's time.
      await tester.dragFrom(
        tester.getCenter(find.byType(TerminalPage).first) -
            const Offset(120, 0),
        const Offset(300, 0),
      );
      await settle(tester, const Duration(milliseconds: 600));
      await tester.tap(find.byKey(const ValueKey('find-new-harness')));
      await settle(tester, const Duration(seconds: 1));
      await tester.tap(find.text('project'));
      await settle(tester, const Duration(milliseconds: 500));
      await tester.tap(
        find.textContaining('studio:~/code/web', findRichText: true),
      );
      await settle(tester, const Duration(milliseconds: 500));
      await tester.enterText(find.byType(TextField), 'fix the flaky test');
      tester.view.viewInsets = const FakeViewPadding(bottom: 900);
      addTearDown(tester.view.resetViewInsets);
      await tester.pump();
      await tester.tap(find.text('Start'));
      await settle(tester, const Duration(seconds: 3));

      await settle(tester, const Duration(seconds: 10));

      expect(find.text('That’s Harness.'), findsOneWidget);
      await closeDown(tester);
    },
  );

  // Each sample harness's chat is told from the script its terminal plays (#6230): the same ask, the
  // same tools, folded as the chat folds them, and the same answer.
  testWidgets(
    "every sample agent's chat opens with the turns its terminal shows",
    (tester) async {
      chatViewStore.storageForTest = MemoryKeyValueStore();
      await openSample(tester);
      for (final (machine, agent, asked, answer, tool) in const [
        (
          _studio,
          'sample-fix-login',
          'log users out after exactly an hour',
          'reproduce it first',
          'src/auth/session.ts',
        ),
        (
          _studio,
          'sample-refactor-db',
          'split the sessions table',
          'The migration is written',
          'db/schema.sql',
        ),
        (
          _studio,
          'sample-api-tests',
          'run the API tests and fix anything flaky',
          'All 58 API tests pass',
          'npm test -- api',
        ),
        (
          'sample-laptop',
          'sample-docs-site',
          'dark-mode toggle to the docs header',
          'add the toggle to the header',
          'npm run build',
        ),
        (
          'sample-laptop',
          'sample-mobile-ui',
          'show the machine name under each harness',
          'Each row in Find now shows its machine',
          'flutter test test/find_test.dart',
        ),
      ]) {
        await open(tester, agent, machine);
        await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
        await settle(tester, const Duration(milliseconds: 500));
        await tester.tap(find.text('Show chat'));
        await settle(tester, const Duration(seconds: 2));
        expect(find.byType(ChatTranscriptView), findsOneWidget, reason: agent);
        expect(
          find.text("Couldn't load the chat."),
          findsNothing,
          reason: agent,
        );
        Finder inChat(String text) => find.descendant(
          of: find.byType(ChatTranscriptView),
          matching: find.textContaining(text, findRichText: true),
        );
        // A tool's own row, below its run: a working run's row may name its latest step too.
        int toolRows(String text) => inChat(text)
            .evaluate()
            .where(
              (row) => row.findAncestorWidgetOfExactType<ChatRunRow>() == null,
            )
            .length;
        expect(inChat(answer), findsWidgets, reason: agent);
        expect(toolRows(tool), 0, reason: '$agent: its run is folded');
        await tester.tap(
          find
              .descendant(
                of: find.byType(ChatTranscriptView),
                matching: find.byType(ChatRunRow),
              )
              .first,
        );
        await settle(tester, const Duration(milliseconds: 500));
        expect(toolRows(tool), greaterThan(0), reason: '$agent: its run opens');
        // A question's card under the conversation leaves it less room: what was asked is up the chat.
        final chat = tester.getRect(find.byType(ChatTranscriptView));
        for (var i = 0; i < 10 && inChat(asked).evaluate().isEmpty; i++) {
          await tester.dragFrom(
            Offset(chat.center.dx, chat.top + 160),
            const Offset(0, 200),
          );
          await settle(tester, const Duration(milliseconds: 300));
        }
        expect(inChat(asked), findsWidgets, reason: agent);
      }
      await closeDown(tester);
    },
  );

  testWidgets('in chat, Stop shows while a harness works, and stops it', (
    tester,
  ) async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(true);
    addTearDown(() => chatViewStore.setChatByDefault(false));
    final notifier = await openSample(tester);
    expect(notifier.agentIsProcessing(_studio, 'sample-fix-login'), isTrue);

    await tester.tap(find.byTooltip('Stop'));
    await settle(tester, const Duration(seconds: 1));

    expect(notifier.agentIsProcessing(_studio, 'sample-fix-login'), isFalse);
    expect(find.byTooltip('Stop'), findsNothing);
    // The chat shows the turn ended: no working row is left, and its composer offers Send again.
    expect(find.byType(TypingDots), findsNothing);
    expect(find.textContaining('Working…'), findsNothing);
    expect(
      find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byTooltip('Send'),
      ),
      findsOneWidget,
    );
    await closeDown(tester);
  });

  testWidgets(
    'in chat, a message sent to each sample agent gets its reply there',
    (tester) async {
      chatViewStore.storageForTest = MemoryKeyValueStore();
      await chatViewStore.setChatByDefault(true);
      addTearDown(() => chatViewStore.setChatByDefault(false));
      final notifier = await openSample(tester);
      for (final (machine, agent) in const [
        (_studio, 'sample-fix-login'),
        (_studio, 'sample-api-tests'),
        ('sample-laptop', 'sample-docs-site'),
        ('sample-laptop', 'sample-mobile-ui'),
      ]) {
        await open(tester, agent, machine);
        expect(find.byType(ChatTranscriptView), findsOneWidget, reason: agent);
        await sendInChat(tester, 'show the diff');
        await settle(tester, const Duration(seconds: 10));
        expect(inChat('show the diff'), findsWidgets, reason: agent);
        expect(inChat('Here is what changed.'), findsWidgets, reason: agent);
        expect(inChat('That is the whole diff'), findsWidgets, reason: agent);
        expect(
          screenOf(notifier, agent, machine),
          contains('That is the whole diff'),
          reason: '$agent: its terminal tells the same reply',
        );
      }

      // One's own, with a first task: its chat tells the task and its reply, as its terminal does.
      await startOwn(tester);
      await settle(tester, const Duration(seconds: 10));
      final made = notifier
          .stateOf(_studio)!
          .agents
          .where((agent) => agent.id.startsWith('sample-new-'))
          .single;
      expect(notifier.focusedPane?.agentId, made.id);
      expect(find.byType(ChatTranscriptView), findsOneWidget);
      expect(inChat('fix the flaky test'), findsWidgets);
      expect(inChat('all 21 tests pass now'), findsWidgets);
      expect(screenOf(notifier, made.id), contains('all 21 tests pass now'));
      await closeDown(tester);
    },
  );

  testWidgets("in chat, refactor-db's question is answered from its card", (
    tester,
  ) async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(true);
    addTearDown(() => chatViewStore.setChatByDefault(false));
    final notifier = await openSample(tester);
    await open(tester, 'sample-refactor-db');
    final yes = find.descendant(
      of: find.byType(ChatTranscriptView),
      matching: find.text('1. Yes'),
    );
    expect(yes, findsOneWidget, reason: 'the card offers its answers');

    // The card's answers stand under its words: scrolled to, as a person scrolls the card.
    await tester.ensureVisible(yes);
    await tester.pump();
    await tester.tap(yes);
    await settle(tester, const Duration(seconds: 15));
    expect(notifier.questionFor(_studio, 'sample-refactor-db'), isNull);
    expect(inChat('Migration applied'), findsWidgets);
    expect(inChat('Split done'), findsWidgets, reason: 'that turn ended');
    await closeDown(tester);
  });

  // As the daemon does (cli/src/lib/sessionInput.ts, `held`): a message is not typed under a
  // question, and comes back to the box with why, to be sent again once it is answered.
  testWidgets(
    'in chat, a message sent while refactor-db asks comes back to the box, '
    'and goes after the answer',
    (tester) async {
      chatViewStore.storageForTest = MemoryKeyValueStore();
      await chatViewStore.setChatByDefault(true);
      addTearDown(() => chatViewStore.setChatByDefault(false));
      final notifier = await openSample(tester);
      // What came back is not sent again by the same press (`SentMessages.justBack`): timed on
      // the test's clock, which the settles move.
      notifier.syncClock = tester.binding.clock.now;
      await open(tester, 'sample-refactor-db');
      const line =
          'Claude Code is asking for permission. Answer it first, in the app '
          'or in its terminal, then send the message again.';
      final box = find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byType(TextField),
      );

      await sendInChat(tester, 'show the diff');
      await settle(tester, const Duration(seconds: 3));
      expect(tester.widget<TextField>(box).controller!.text, 'show the diff');
      expect(find.text(line), findsOneWidget);
      expect(inChat('Here is what changed.'), findsNothing);

      final yes = find.descendant(
        of: find.byType(ChatTranscriptView),
        matching: find.text('1. Yes'),
      );
      await tester.ensureVisible(yes);
      await tester.pump();
      await tester.tap(yes);
      await settle(tester, const Duration(seconds: 2));
      expect(find.text(line), findsNothing, reason: 'its question is answered');

      await tester.tap(
        find.descendant(
          of: find.byType(ChatComposer),
          matching: find.byTooltip('Send'),
        ),
      );
      await settle(tester, const Duration(seconds: 20));
      expect(tester.widget<TextField>(box).controller!.text, isEmpty);
      expect(inChat('show the diff'), findsWidgets);
      expect(inChat('That is the whole diff'), findsWidgets);
      await closeDown(tester);
    },
  );

  testWidgets('chat and terminal tell the same turn', (tester) async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(true);
    addTearDown(() => chatViewStore.setChatByDefault(false));
    final runtime = SampleRuntime();
    final notifier = await openSample(tester, runtime: runtime);
    final harness = runtime.harnessOf(_studio, 'sample-fix-login')!;
    expect(find.byType(ChatTranscriptView), findsOneWidget);

    // What it says now came after its chat was read: told to it as it was said.
    await settle(tester, const Duration(seconds: 6));
    expect(harness.working, isTrue);
    final newest = harness.transcript.whereType<SayEntry>().last.text;
    // Its last words, after any code: the chat draws that as Markdown, and the terminal wraps it.
    final plain = newest.split('`').last.trim().split(' ');
    final words = plain.skip(plain.length - 4).join(' ');
    expect(inChat(words), findsWidgets, reason: 'the chat has it');

    await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(find.text('Show terminal'));
    await settle(tester, const Duration(seconds: 1));
    expect(find.byType(ChatTranscriptView), findsNothing);
    expect(
      screenOf(notifier, 'sample-fix-login'),
      contains(words),
      reason: 'the terminal has it too',
    );
    await closeDown(tester);
  });

  // The closing card's green button leads to the page that says how to set a computer up, not
  // back to Settings, where the sample was opened from (#6230).
  testWidgets(
    'Set up my computer on the closing card opens the way to set one up',
    (tester) async {
      tester.view.physicalSize = const Size(1170, 2532);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final real = viewerApp().app;
      addTearDown(real.dispose);
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          home: SettingsPage(notifier: real, large: false),
        ),
      );
      await tester.scrollUntilVisible(find.text('Try the sample'), 200);
      await tester.tap(find.text('Try the sample'));
      await settle(tester, const Duration(seconds: 2));
      await tester.tap(find.text('fix-login', findRichText: true).first);
      await settle(tester, const Duration(seconds: 2));
      await startOwn(tester);
      // The card comes a while after one's own harness is running.
      await settle(tester, const Duration(seconds: 10));
      await tester.tap(find.text('Set up my computer'));
      await settle(tester, const Duration(seconds: 2));

      expect(
        find.byType(PhoneShell),
        findsNothing,
        reason: 'the sample is left',
      );
      expect(find.text('On your computer, go to'), findsOneWidget);
      await closeDown(tester);
    },
  );

  testWidgets('Rename and Stop in the … menu work', (tester) async {
    final notifier = await openSample(tester);
    await open(tester, 'sample-docs-site', 'sample-laptop');

    await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(find.text('Rename'));
    await settle(tester, const Duration(milliseconds: 500));
    await tester.enterText(find.byType(TextField).last, 'docs-dark-mode');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await settle(tester, const Duration(seconds: 1));
    expect(
      notifier
          .stateOf('sample-laptop')!
          .agents
          .any((agent) => agent.name == 'docs-dark-mode'),
      isTrue,
    );

    await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(find.text('Stop this harness'));
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(find.text('Stop').last);
    await settle(tester, const Duration(seconds: 2));
    expect(
      notifier
          .stateOf('sample-laptop')!
          .agents
          .any((agent) => agent.id == 'sample-docs-site'),
      isFalse,
    );
    await closeDown(tester);
  });

  // The sample's Chat UI is its own (#6230): the real app's choice is never touched, however the
  // sample goes. Here it is taken away without Leave, as a sign-in or a replaced route does.
  testWidgets('Chat UI set in the sample leaves the real choice as it was', (
    tester,
  ) async {
    final storage = MemoryKeyValueStore();
    chatViewStore.storageForTest = storage;
    await chatViewStore.setChatByDefault(true);
    await chatViewStore.setChatByDefault(false);
    addTearDown(() => chatViewStore.setChatByDefault(false));
    final saved = Map.of(storage.values);
    expect(saved['chat_ui_default'], 'terminal');

    await openSample(tester);
    await flipChatUi(tester);
    expect(
      tester.widget<Switch>(find.byType(Switch).last).value,
      isTrue,
      reason: "the sample's Settings shows its own choice",
    );
    expect(chatViewStore.chatByDefault, isFalse);
    expect(storage.values, saved);
    await closeDown(tester);

    expect(chatViewStore.chatByDefault, isFalse);
    expect(storage.values, saved);
  });

  // The real app's pages stay mounted under the sample (#6230). Chat UI turned on in the sample must
  // neither turn them to chat nor have them read their real computer's conversations.
  testWidgets(
    "Chat UI set in the sample leaves the real app's pages under it as they were",
    (tester) async {
      final storage = MemoryKeyValueStore();
      chatViewStore.storageForTest = storage;
      await chatViewStore.setChatByDefault(true);
      await chatViewStore.setChatByDefault(false);
      addTearDown(() => chatViewStore.setChatByDefault(false));
      final saved = Map.of(storage.values);
      tester.view.physicalSize = const Size(1170, 2532);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final conn = EdgeConn();
      final app = edgeApp(agents: [edgeAgent('a')], conn: conn);
      final realPage = find.byWidgetPredicate(
        (widget) => widget is TerminalPage && widget.notifier == app,
        skipOffstage: false,
      );
      final realChat = find.descendant(
        of: realPage,
        matching: find.byType(ChatTranscriptView, skipOffstage: false),
        skipOffstage: false,
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          home: TerminalPage(
            notifier: app,
            machineId: 'm',
            agentId: 'a',
            voice: edgeVoice().voice,
          ),
        ),
      );
      await settle(tester, const Duration(seconds: 1));
      expect(realPage, findsOneWidget);
      expect(realChat, findsNothing);

      unawaited(openSampleMode(tester.element(realPage)));
      await settle(tester, const Duration(seconds: 2));
      await tester.tap(find.text('fix-login', findRichText: true).first);
      await settle(tester, const Duration(seconds: 2));
      conn.requests.clear();
      await flipChatUi(tester);
      await tester.tap(find.byType(TtyBackButton).last);
      await settle(tester, const Duration(seconds: 1));
      await open(tester, 'sample-fix-login');
      expect(
        find.byType(ChatTranscriptView),
        findsOneWidget,
        reason: "the sample's own agents open as chat",
      );

      expect(realChat, findsNothing, reason: 'the real page stays a terminal');
      expect(conn.requests, isNot(contains('session_get')));

      await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
      await settle(tester, const Duration(milliseconds: 500));
      await tester.tap(find.text('Settings'));
      await settle(tester, const Duration(seconds: 1));
      await tester.tap(find.text('Leave the sample'));
      await settle(tester, const Duration(seconds: 2));

      expect(find.byType(PhoneShell), findsNothing);
      expect(realChat, findsNothing);
      expect(conn.requests, isNot(contains('session_get')));
      expect(chatViewStore.chatByDefault, isFalse);
      expect(storage.values, saved);

      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 3));
      app.dispose();
      await tester.pump(const Duration(seconds: 30));
    },
  );

  testWidgets(
    'Settings ▸ Chat UI in the sample opens its agents as chat, and leaving puts the choice back',
    (tester) async {
      final storage = MemoryKeyValueStore();
      chatViewStore.storageForTest = storage;
      await chatViewStore.setChatByDefault(true);
      await chatViewStore.setChatByDefault(false);
      addTearDown(() => chatViewStore.setChatByDefault(false));
      final saved = Map.of(storage.values);

      await openSample(tester);
      await flipChatUi(tester);
      expect(chatViewStore.chatByDefault, isFalse);
      await tester.tap(find.byType(TtyBackButton).last);
      await settle(tester, const Duration(seconds: 1));
      await open(tester, 'sample-fix-login');
      expect(find.byType(ChatTranscriptView), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
      await settle(tester, const Duration(milliseconds: 500));
      await tester.tap(find.text('Settings'));
      await settle(tester, const Duration(seconds: 1));
      await tester.tap(find.text('Leave the sample'));
      await settle(tester, const Duration(seconds: 2));

      expect(find.text('Try a sample'), findsOneWidget);
      expect(chatViewStore.chatByDefault, isFalse);
      expect(storage.values, saved);
      await closeDown(tester);
    },
  );

  testWidgets('Leave sample in Settings goes back and ends it', (tester) async {
    final notifier = await openSample(tester);

    await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
    await settle(tester, const Duration(milliseconds: 500));
    await tester.tap(find.text('Settings'));
    await settle(tester, const Duration(seconds: 1));
    expect(find.text('Sign out'), findsNothing);
    await tester.tap(find.text('Leave the sample'));
    await settle(tester, const Duration(seconds: 2));

    expect(find.byType(PhoneShell), findsNothing);
    expect(find.text('Try a sample'), findsOneWidget);
    expect(SampleMode.ofNotifier(notifier), isNull);
    expect(() => notifier.addListener(() {}), throwsFlutterError);
    await closeDown(tester);
  });
}
