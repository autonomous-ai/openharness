import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/access_token_source.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agents_list_page.dart';
import 'package:harness_mobile/phone/desk_tab_filter_bar.dart';
import 'package:harness_mobile/phone/new_agent_page.dart';
import 'package:harness_mobile/phone/phone_shell.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/new_agent_draft.dart';
import 'package:harness_mobile/phone/welcome/how_it_works.dart';
import 'package:harness_mobile/core/local_key_value_store.dart';
import 'package:harness_mobile/phone/welcome/focus_hints.dart';
import 'package:harness_mobile/phone/link_page.dart';
import 'package:harness_mobile/phone/machines_tab.dart';
import 'package:harness_mobile/phone/welcome/phone_welcome.dart';
import 'package:harness_mobile/phone/welcome/your_computer.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart' as grid;
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/widgets/engine_identity.dart';
import 'package:harness_mobile/ws/ws_conn.dart';
import 'package:xterm/xterm.dart';

import '../accounts_list_fixture.dart';
import '../desk_fixture.dart';
import '../sharing/fake_shared_dial.dart' as shared;
import '../viewer_app_fixture.dart';
import '../voice_fakes.dart';

/// Renders the phone's three screens — Focus, Find, New — at iPhone 14 size in
/// the real system fonts, to PNGs a reviewer (or an agent without a phone) can
/// look at. Find in a tab is drawn at a Pixel 7 size too, still in SF: a real
/// Android phone draws its own sans face.
///
/// Skipped unless PHONE_RENDER_DIR names a directory to write into:
///
///     PHONE_RENDER_DIR=/tmp/renders flutter test test/render/phone_screens_render_test.dart
///
/// macOS only: it loads SF Mono and SF Pro from /Library/Fonts, the static
/// faces with their true weights. A Mac without them installed falls back to the
/// system's own SF (/System/Library/Fonts/SFNSMono.ttf and SFNS.ttf), which every
/// Mac has, so the suite still draws text rather than failing on a missing file.
final _outDir = Platform.environment['PHONE_RENDER_DIR'];

/// A phone's screen in pixels, its pixels per point, and its system bars' insets in points.
typedef _Phone = ({
  String name,
  Size pixels,
  double ratio,
  double top,
  double bottom,
});

/// iPhone 14: every screen is drawn at this size.
const _Phone _iPhone = (
  name: 'iphone',
  pixels: Size(1170, 2532),
  ratio: 3.0,
  top: 47.0,
  bottom: 34.0,
);

/// Pixel 7, 411 x 914 dp: an Android phone's size, for the screens a pull request shows on both.
const _Phone _android = (
  name: 'android',
  pixels: Size(1080, 2400),
  ratio: 2.625,
  top: 24.0,
  bottom: 24.0,
);

/// Claude Code, mid-turn, the way its TUI draws on a phone-width terminal.
const _claudeOutput = [
  '\x1b[1m⏺\x1b[0m I\'ll look at how Find ranks them first.\r\n',
  '\r\n',
  '\x1b[32m⏺\x1b[0m \x1b[1mRead\x1b[0m(lib/phone/phone_search_rank.dart)\r\n',
  '  ⎿  Read \x1b[1m262\x1b[0m lines\r\n',
  '\r\n',
  '\x1b[1m⏺\x1b[0m The empty-query branch sorts by this\r\n',
  '  phone\'s visits first, then by activity.\r\n',
  '  The desktop does the opposite.\r\n',
  '\r\n',
  '\x1b[32m⏺\x1b[0m \x1b[1mUpdate\x1b[0m(lib/phone/phone_search_rank.dart)\r\n',
  '  ⎿  Updated with \x1b[32m18\x1b[0m additions and\r\n',
  '     \x1b[31m7\x1b[0m removals\r\n',
  '     \x1b[2m183\x1b[0m \x1b[31m-    if (needle.isEmpty) {\x1b[0m\r\n',
  '     \x1b[2m183\x1b[0m \x1b[32m+    if (byActivity || empty) {\x1b[0m\r\n',
  '\r\n',
  '\x1b[32m⏺\x1b[0m \x1b[1mBash\x1b[0m(flutter test test/search_test.dart)\r\n',
  '  ⎿  00:01 +42: All tests passed!\r\n',
  '\r\n',
  '\x1b[1m⏺\x1b[0m Find now orders by last use, the\r\n',
  '  same order as the desktop\'s ⌘P. Typing\r\n',
  '  filters without reordering.\r\n',
  '\r\n',
  '\x1b[38;5;208m✻\x1b[0m Committing… \x1b[2m(12s · ↓ 1.8k tokens)\x1b[0m\r\n',
  '\r\n',
  '\x1b[2m╭────────────────────────────────────────╮\x1b[0m\r\n',
  '\x1b[2m│\x1b[0m > \x1b[2m                                     │\x1b[0m\r\n',
  '\x1b[2m╰────────────────────────────────────────╯\x1b[0m\r\n',
  '  \x1b[35m⏵⏵ auto mode on\x1b[0m \x1b[2m(shift+tab to cycle)\x1b[0m\r\n',
];

class _Conn extends WsConn {
  _Conn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => switch (type) {
    'engines_probe' => {
      'engines': [
        {'engine': 'claude', 'installed': true},
        {'engine': 'codex', 'installed': true, 'supportsCodexHome': true},
      ],
    },
    'git_project_info' => {
      'isGit': true,
      'branch': 'main',
      'defaultRef': 'refs/heads/main',
      'branches': [
        {'ref': 'refs/heads/main', 'name': 'main'},
      ],
    },
    'grid_models_list' => {
      'supportsModelLaunch': true,
      'localModelEngines': ['claude', 'codex'],
      'grids': [
        {
          'name': 'own',
          'own': true,
          'models': [
            {'id': 'qwen-coder', 'node': 'studio'},
          ],
        },
        {
          'name': 'team-grid',
          'models': [
            {'id': 'shared-coder', 'node': 'server'},
          ],
        },
      ],
    },
    _ => {},
  };
}

Future<void> _loadFont(
  String family,
  List<String> files, {
  String dir = '/Library/Fonts',
}) async {
  final loader = FontLoader(family);
  for (final file in files) {
    final bytes = await File('$dir/$file').readAsBytes();
    loader.addFont(Future.value(ByteData.view(bytes.buffer)));
  }
  await loader.load();
}

/// The static SF faces when installed in /Library/Fonts, for their true weights;
/// else the system's variable SF, which every Mac has.
Future<void> _loadSf(
  String family,
  List<String> files, {
  required String system,
}) => File('/Library/Fonts/${files.first}').existsSync()
    ? _loadFont(family, files)
    : _loadFont(family, [system], dir: '/System/Library/Fonts');

Future<void> _loadFonts() async {
  const mono = [
    'SF-Mono-Regular.otf',
    'SF-Mono-Medium.otf',
    'SF-Mono-Semibold.otf',
    'SF-Mono-Bold.otf',
  ];
  const sans = [
    'SF-Pro-Text-Regular.otf',
    'SF-Pro-Text-Medium.otf',
    'SF-Pro-Text-Semibold.otf',
    'SF-Pro-Text-Bold.otf',
  ];
  for (final family in ['.AppleSystemUIFontMonospaced', 'SF Mono']) {
    await _loadSf(family, mono, system: 'SFNSMono.ttf');
  }
  for (final family in ['.AppleSystemUIFont', 'SF Pro Text']) {
    await _loadSf(family, sans, system: 'SFNS.ttf');
  }
  // The icons still on screen (the mic's glyph, the key bar), from the package in the pub cache.
  final lucide =
      '${Platform.environment['HOME']}/.pub-cache/hosted/pub.dev/lucide_icons_flutter-3.1.19/assets';
  if (Directory(lucide).existsSync()) {
    await _loadFont('packages/lucide_icons_flutter/Lucide', [
      'lucide.ttf',
    ], dir: lucide);
    for (final weight in [100, 200, 300, 400, 500, 600]) {
      await _loadFont('packages/lucide_icons_flutter/Lucide$weight', [
        'LucideVariable-w$weight.ttf',
      ], dir: '$lucide/build_font');
    }
  }
  // Material's, for the Apple logo on the set-up page — from the Flutter SDK running the test.
  final material =
      '${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts';
  if (File('$material/MaterialIcons-Regular.otf').existsSync()) {
    await _loadFont('MaterialIcons', [
      'MaterialIcons-Regular.otf',
    ], dir: material);
  }
}

Agent _agent(
  String id,
  String name, {
  required String cwd,
  required int minutesAgo,
  String engine = 'claude',
}) => Agent(
  id: id,
  name: name,
  engine: engine,
  sessionId: 'session-$id',
  status: 'active',
  project: AgentProject(name: cwd.split('/').last, cwd: cwd, branch: 'main'),
  updatedAt: DateTime.now().subtract(Duration(minutes: minutesAgo)),
  terminalAvailable: true,
);

void main() {
  final skip = _outDir == null || !Platform.isMacOS;

  late AppNotifier notifier;
  late VoiceInputController voice;
  late ValueNotifier<String> language;

  setUp(() async {
    if (skip) return;
    newAgentDraft = null;
    notifier = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (_) => _Conn(),
    );
    const m2 = Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      name: 'M2',
    );
    const mini = Machine(
      machineId: 'mini',
      authMode: MachineAuthMode.remote,
      name: 'mini',
    );
    notifier.machines = [m2, mini];
    notifier.machineStates['m'] = MachineState(m2)
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..agents = [
        _agent(
          'a',
          'hn',
          cwd: '/Users/me/code/autonomous-harness',
          minutesAgo: 3,
        ),
        _agent(
          'b',
          'docs-rewrite',
          cwd: '/Users/me/code/site',
          minutesAgo: 120,
        ),
      ];
    notifier.machineStates['mini'] = MachineState(mini)
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..agents = [
        _agent('c', 'api-fix', cwd: '/Users/me/code/api', minutesAgo: 40),
      ];
    // One asking, one working — Find's `needs you` and its state words.
    notifier.machineStates['mini']!.blockedAgents['c'] = PendingQuestion(
      machineId: 'mini',
      agentId: 'c',
      requestId: 'q1',
      answerKey: '1',
      prompt: 'Run the migration on the test db?',
      options: const ['Yes', 'No'],
      multi: false,
      since: DateTime.now().subtract(const Duration(minutes: 2)),
    );
    notifier.machineStates['m']!.processingAgentIds.add('b');
    final session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'hn',
      engineId: 'claude',
      send: (type, payload) async => true,
      sendBinary: (_) async => true,
    );
    session.status = TerminalSessionStatus.controlling;
    session.streamId = 's';
    // A screen to show — kept from "last time", which is what a render needs: the live path waits
    // for a keyframe this fixture has no machine to send.
    // 42 columns: what a 390pt phone fits at 14pt SF Mono between the two 12pt
    // gutters, measured. The live terminal resizes itself to the view; this
    // fixture has no machine to answer a resize, so a wider seed would render
    // clipped at the right edge — a fixture fault a reviewer reads as the app's.
    final screen = Terminal(maxLines: 1000)..resize(42, 49);
    for (var line = 0; line < 60; line++) {
      screen.write('earlier output line $line\r\n');
    }
    for (final chunk in _claudeOutput) {
      screen.write(chunk);
    }
    session.seedScreen(screen);
    notifier.adoptSessionForTest(session);
    await notifier.projectHistory.select(
      'm',
      '/Users/me/code/autonomous-harness',
    );
    language = ValueNotifier('en');
    voice = VoiceInputController(
      transcriber: FakeTranscriber().call,
      recorder: FakeVoiceRecorder(),
      language: language,
    );
  });

  tearDown(() {
    if (skip) return;
    newAgentDraft = null;
    voice.dispose();
    language.dispose();
    notifier.dispose();
  });

  Future<void> shoot(WidgetTester tester, GlobalKey key, String name) async {
    await tester.runAsync(() async {
      final boundary =
          key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      // The phone's own pixels: 1170 x 2532 on the iPhone, 1080 x 2400 on the Pixel.
      final image = await boundary.toImage(
        pixelRatio: tester.view.devicePixelRatio,
      );
      final png = await image.toByteData(format: ui.ImageByteFormat.png);
      final file = File('$_outDir/$name.png');
      await file.parent.create(recursive: true);
      await file.writeAsBytes(png!.buffer.asUint8List());
    });
    // Done with the screen: take it down and run its clocks out, so no timer outlives the test.
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 10));
  }

  Future<GlobalKey> pumpScreen(
    WidgetTester tester,
    Widget home, {
    Brightness brightness = Brightness.dark,
    _Phone phone = _iPhone,
  }) async {
    await tester.runAsync(_loadFonts);
    tester.view.physicalSize = phone.pixels;
    tester.view.devicePixelRatio = phone.ratio;
    final bars = FakeViewPadding(
      top: phone.top * phone.ratio,
      bottom: phone.bottom * phone.ratio,
    );
    tester.view.padding = bars;
    tester.view.viewPadding = bars;
    addTearDown(tester.view.reset);
    final key = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: grid.buildAppTheme(brightness: brightness),
          home: home,
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(milliseconds: 200));
    return key;
  }

  TerminalPage focus() => TerminalPage(
    notifier: notifier,
    machineId: 'm',
    agentId: 'a',
    voice: voice,
  );

  PhoneWelcome welcome() => PhoneWelcome(
    notifier: notifier,
    sendCode: (_) async {},
    signIn: (_, _) async {},
  );

  testWidgets('welcome', skip: skip, (tester) async {
    final key = await pumpScreen(tester, welcome());
    await shoot(tester, key, '0-welcome');
  });

  /// The welcome's quiet line: the emailed code.
  Future<void> toEmail(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('welcome-continue-email')));
    await tester.pump(const Duration(milliseconds: 300));
  }

  testWidgets('welcome, email', skip: skip, (tester) async {
    final key = await pumpScreen(tester, welcome());
    await toEmail(tester);
    await tester.enterText(
      find.byKey(const Key('welcome-email')).last,
      'ada@example.com',
    );
    await tester.pump();
    await shoot(tester, key, '0b-welcome-email');
  });

  testWidgets('welcome, code', skip: skip, (tester) async {
    final key = await pumpScreen(tester, welcome());
    await toEmail(tester);
    await tester.enterText(find.byType(TextField), 'ada@example.com');
    await tester.tap(find.text('Send code'));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.enterText(find.byType(TextField), '42');
    await tester.pump();
    await shoot(tester, key, '0c-welcome-code');
  });

  testWidgets('on your computer, go to', skip: skip, (tester) async {
    final key = await pumpScreen(tester, YourComputerPage(notifier: notifier));
    await shoot(tester, key, '0d-your-computer');
  });

  testWidgets('your computer, ready', skip: skip, (tester) async {
    final key = await pumpScreen(tester, YourComputerPage(notifier: notifier));
    const studio = Machine(
      machineId: 'studio',
      authMode: MachineAuthMode.remote,
      name: 'MacBook Pro',
    );
    notifier.machines = [...notifier.machines, studio];
    notifier.notifyListeners();
    // Past the laptop lighting, before the page goes back. The moment's clock starts on the frame
    // after the one that draws it joined.
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 1200));
    await shoot(tester, key, '0e-your-computer-ready');
  });

  void addOtherComputers() {
    const studio = Machine(
      machineId: 'studio',
      authMode: MachineAuthMode.remote,
      name: 'studio',
    );
    const laptop = Machine(
      machineId: 'laptop',
      authMode: MachineAuthMode.remote,
      name: 'laptop',
    );
    notifier.machines = [...notifier.machines, studio, laptop];
    notifier.machineStates['studio'] = MachineState(studio)
      ..nodeOnline = true
      ..needsLink = true
      ..agentLoadStatus = AgentLoadStatus.needsLink;
    notifier.machineStates['laptop'] = MachineState(laptop)..nodeOnline = false;
  }

  testWidgets('computers', skip: skip, (tester) async {
    addOtherComputers();
    final key = await pumpScreen(tester, MachinesTab(notifier: notifier));
    await shoot(tester, key, '0e-computers');
  });

  testWidgets('unlock a computer', skip: skip, (tester) async {
    addOtherComputers();
    final key = await pumpScreen(
      tester,
      LinkPage(notifier: notifier, machineId: 'studio'),
    );
    await shoot(tester, key, '0f-unlock');
  });

  testWidgets('how it works', skip: skip, (tester) async {
    final key = await pumpScreen(tester, const HowItWorksPage());
    await shoot(tester, key, '0g-how-it-works');
  });

  testWidgets('focus', skip: skip, (tester) async {
    final key = await pumpScreen(tester, focus());
    await shoot(tester, key, '1-focus');
  });

  testWidgets('focus, scrolled up while output arrives', skip: skip, (
    tester,
  ) async {
    final key = await pumpScreen(tester, focus());
    await tester.drag(find.byType(TerminalView), const Offset(0, 400));
    await tester.pump(const Duration(milliseconds: 200));
    final session = notifier.panes.first.session!;
    session.outputTicks.value++;
    session.terminal.write('more output\r\n');
    await tester.pump(const Duration(milliseconds: 200));
    await shoot(tester, key, '2-focus-scrolled');
  });

  testWidgets('find', skip: skip, (tester) async {
    final key = await pumpScreen(tester, focus());
    await tester.dragFrom(
      tester.getCenter(find.byType(TerminalPage).first) - const Offset(120, 0),
      const Offset(300, 0),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await shoot(tester, key, '3-find');
  });

  testWidgets('new', skip: skip, (tester) async {
    final key = await pumpScreen(
      tester,
      NewAgentPage(notifier: notifier, machineId: 'm', voice: voice),
    );
    await tester.pump(const Duration(milliseconds: 400));
    await shoot(tester, key, '4-new');
  });

  testWidgets('focus, keyboard up', skip: skip, (tester) async {
    final key = await pumpScreen(tester, focus());
    await tester.tap(find.byType(TerminalView));
    await tester.pump();
    tester.view.viewInsets = const FakeViewPadding(bottom: 336 * 3);
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pump(const Duration(milliseconds: 300));
    await shoot(tester, key, '1b-focus-keyboard');
  });

  testWidgets('focus, recording', skip: skip, (tester) async {
    final key = await pumpScreen(tester, focus());
    await tester.tap(find.byType(VoiceMicCore));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await shoot(tester, key, '1c-focus-recording');
    // The take's clock is the controller's, not the screen's: throw the take away to stop it.
    voice.clear();
    await tester.pump(const Duration(seconds: 1));
  });

  testWidgets('focus, prompt', skip: skip, (tester) async {
    final key = await pumpScreen(tester, focus());
    notifier.panes.first.session!.terminal.write(
      '\r\n\x1b[2m──────────────────────────────────────────\x1b[0m\r\n'
      ' \x1b[1mBash command\x1b[0m\r\n'
      '   rm -rf build/ && flutter build ios\r\n'
      ' Do you want to proceed?\r\n'
      ' \x1b[36m❯ 1. Yes\x1b[0m\r\n'
      "   2. Yes, and don't ask again for rm\r\n"
      '      commands\r\n'
      '   3. No, and tell Claude what to do\r\n'
      '      differently\r\n'
      '\r\n'
      ' \x1b[2mEsc to cancel · Enter to confirm\x1b[0m',
    );
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pump(const Duration(milliseconds: 300));
    await shoot(tester, key, '1e-focus-prompt');
  });

  // Codex's update prompt, its answers each a band a tap presses: until 2026-11-09 its
  // `enter continue` footer went unread, and a tap on "1. Update now" pressed nothing.
  for (final brightness in Brightness.values) {
    testWidgets('focus, Codex update prompt, ${brightness.name}', skip: skip, (
      tester,
    ) async {
      notifier.machineStates['m']!.agents[0] = _agent(
        'a',
        'hn',
        cwd: '/Users/me/code/autonomous-harness',
        minutesAgo: 3,
        engine: 'codex',
      );
      final key = await pumpScreen(tester, focus(), brightness: brightness);
      // Codex asks as it starts, on an empty screen, the prompt at its foot.
      notifier.panes.first.session!.terminal.write(
        '\x1b[2J\x1b[H${'\r\n' * 36}'
        '  \x1b[1mUpdate available\x1b[0m · 0.165.0 → 0.167.0\r\n'
        '  \x1b[2mRelease notes:\x1b[0m\r\n'
        '  \x1b[2;4mhttps://github.com/openai/codex/releas\x1b[0m\r\n'
        '  \x1b[2;4mes/latest\x1b[0m\r\n'
        '\r\n'
        '\x1b[36m› 1. Update now (runs `npm install -g\r\n'
        '     @openai/codex`)\x1b[0m\r\n'
        '  2. Skip\r\n'
        '  3. Skip until next version\r\n'
        '\r\n'
        '  enter \x1b[2mcontinue ·\x1b[0m esc \x1b[2mskip\x1b[0m',
      );
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump(const Duration(milliseconds: 300));
      await shoot(tester, key, '1f-focus-codex-update-${brightness.name}');
    });
  }

  testWidgets('focus, first time', skip: skip, (tester) async {
    final key = await pumpScreen(
      tester,
      Stack(
        children: [
          focus(),
          Positioned.fill(
            child: FocusHints(
              micBottom: 34 + 4 * 15.6,
              // Asked for again (Settings ▸ Show the tips again): never by themselves.
              store: FocusHintsSeen(
                storage: _MemoryStore()..write('phone_focus_hints_v1', 'again'),
              ),
            ),
          ),
        ],
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
    await shoot(tester, key, '1f-focus-first-time');
  });

  testWidgets('focus, actions', skip: skip, (tester) async {
    final key = await pumpScreen(tester, focus());
    // The title opens the harness's actions — rename, restart, paste…
    await tester.tap(find.text('hn', findRichText: true).first);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await shoot(tester, key, '1d-focus-actions');
  });

  Future<void> openFind(WidgetTester tester) async {
    await tester.dragFrom(
      tester.getCenter(find.byType(TerminalPage).first) - const Offset(120, 0),
      const Offset(300, 0),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
  }

  testWidgets('find, typed', skip: skip, (tester) async {
    final key = await pumpScreen(tester, focus());
    await openFind(tester);
    await tester.enterText(find.byType(TextField), 'ap');
    await tester.pump(const Duration(milliseconds: 200));
    await shoot(tester, key, '3b-find-typed');
  });

  testWidgets('find, commands', skip: skip, (tester) async {
    final key = await pumpScreen(tester, focus());
    await openFind(tester);
    await tester.enterText(find.byType(TextField), '>');
    await tester.pump(const Duration(milliseconds: 200));
    await shoot(tester, key, '3c-find-commands');
  });

  // Find with a desk tab picked: its chips, the tab lit, and the tab's harnesses in the desk's
  // order, the asking one in the middle. At an Android size too: the fixture's 42-column terminal
  // leaves a strip on the right of the 411 dp screen, which Find covers.
  for (final phone in [_iPhone, _android]) {
    testWidgets('find, in a tab, ${phone.name}', skip: skip, (tester) async {
      notifier.api = DeskApi(
        tabs: [
          const DeskTab(
            id: 'work',
            name: 'Work',
            nameIsCustom: true,
            panes: [
              DeskPaneRef(machineId: 'm', agentId: 'b'),
              DeskPaneRef(machineId: 'mini', agentId: 'c'),
              DeskPaneRef(machineId: 'm', agentId: 'a'),
            ],
          ),
        ],
      );
      await tester.runAsync(notifier.deskSyncForTest);
      notifier.handleAppPaused();
      notifier.selectDeskTab('work');
      final key = await pumpScreen(tester, focus(), phone: phone);
      await openFind(tester);
      await shoot(tester, key, '3d-find-tab-${phone.name}');
    });
  }

  // Each agent's engine mark at the left of its row (#6164): three engines and more, one with no
  // mark of its own, one made from a Store harness, a stopped one with a long name; in light and dark,
  // and at a large text size. Find and the Harnesses page.
  void engines() {
    notifier.machineStates['m']!.agents = [
      ...notifier.machineStates['m']!.agents,
      _agent(
        'x1',
        'release-notes',
        cwd: '/Users/me/code/site',
        minutesAgo: 8,
        engine: 'codex',
      ),
      _agent(
        'x2',
        'lint-sweep',
        cwd: '/Users/me/code/api',
        minutesAgo: 15,
        engine: 'opencode',
      ),
      Agent(
        id: 'x3',
        name: 'board-check',
        engine: 'claude',
        dsh: 'autonomous/kicad',
        dshName: 'KiCad',
        status: 'active',
        project: const AgentProject(name: 'board', cwd: '/Users/me/code/board'),
        updatedAt: DateTime.now().subtract(const Duration(minutes: 25)),
        terminalAvailable: true,
      ),
      _agent(
        'x4',
        'gemini-try',
        cwd: '/Users/me/code/site',
        minutesAgo: 30,
        engine: 'gemini',
      ),
      Agent(
        id: 'x5',
        name: 'migrate-the-billing-service-to-the-new-queue',
        engine: 'codex',
        status: 'stopped',
        project: const AgentProject(name: 'api', cwd: '/Users/me/code/api'),
        updatedAt: DateTime.now().subtract(const Duration(minutes: 50)),
        terminalAvailable: false,
      ),
    ];
  }

  /// The engines' pictures decoded before the shot, so none is drawn blank.
  Future<void> marksLoaded(WidgetTester tester) async {
    final context = tester.element(find.byType(MaterialApp));
    await tester.runAsync(() async {
      for (final engine in ['codex', 'opencode']) {
        await precacheImage(AssetImage(engineIdentity(engine).asset!), context);
      }
    });
    await tester.pump();
  }

  /// The app in [brightness], as Settings ▸ Appearance sets it: a light app on Paper.
  void lookOf(Brightness brightness) {
    final before = (
      grid.AppTheme.brightness.value,
      grid.AppTheme.palette.value,
    );
    addTearDown(() {
      grid.AppTheme.brightness.value = before.$1;
      grid.AppTheme.palette.value = before.$2;
    });
    grid.AppTheme.brightness.value = brightness;
    if (brightness == Brightness.light) {
      grid.AppTheme.palette.value = HarnessPalette.paper;
    }
  }

  for (final brightness in Brightness.values) {
    for (final large in [false, true]) {
      final look = '${brightness.name}${large ? ', large text' : ''}';
      final file = '${brightness.name}${large ? '-large' : ''}';
      testWidgets('find, engine marks, $look', skip: skip, (tester) async {
        engines();
        lookOf(brightness);
        if (large) {
          tester.platformDispatcher.textScaleFactorTestValue = 2.0;
          addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        }
        final key = await pumpScreen(tester, focus(), brightness: brightness);
        await openFind(tester);
        await marksLoaded(tester);
        await shoot(tester, key, '3e-find-marks-$file');
      });

      testWidgets('harnesses, engine marks, $look', skip: skip, (tester) async {
        engines();
        lookOf(brightness);
        if (large) {
          tester.platformDispatcher.textScaleFactorTestValue = 2.0;
          addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        }
        final key = await pumpScreen(
          tester,
          AgentsListPage(notifier: notifier, large: true),
          brightness: brightness,
        );
        await marksLoaded(tester);
        await shoot(tester, key, '3f-harnesses-marks-$file');
      });
    }
  }

  testWidgets('new, task typed', skip: skip, (tester) async {
    final key = await pumpScreen(
      tester,
      NewAgentPage(notifier: notifier, machineId: 'm', voice: voice),
    );
    await tester.enterText(
      find.byType(TextField),
      'Fix the login test that fails on CI, then run the whole suite.',
    );
    await tester.pump(const Duration(milliseconds: 300));
    await shoot(tester, key, '4b-new-task');
  });

  testWidgets('new, keyboard up', skip: skip, (tester) async {
    final key = await pumpScreen(
      tester,
      NewAgentPage(notifier: notifier, machineId: 'm', voice: voice),
    );
    await tester.tap(find.byType(TextField));
    await tester.enterText(find.byType(TextField), 'Fix the login test');
    tester.view.viewInsets = const FakeViewPadding(bottom: 336 * 3);
    await tester.pump(const Duration(milliseconds: 300));
    await shoot(tester, key, '4e-new-keyboard');
  });

  testWidgets('new, project chooser', skip: skip, (tester) async {
    final key = await pumpScreen(
      tester,
      NewAgentPage(notifier: notifier, machineId: 'm', voice: voice),
    );
    await tester.tap(find.text('project'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await shoot(tester, key, '4c-new-project-chooser');
  });

  testWidgets('new, agent chooser', skip: skip, (tester) async {
    final key = await pumpScreen(
      tester,
      NewAgentPage(notifier: notifier, machineId: 'm', voice: voice),
    );
    await tester.tap(find.text('agent'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await shoot(tester, key, '4d-new-agent-chooser');
  });

  Future<GlobalKey> expandedNew(WidgetTester tester, String engine) async {
    final key = await pumpScreen(
      tester,
      NewAgentPage(notifier: notifier, machineId: 'm', voice: voice),
    );
    await tester.tap(find.text('agent'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    final choice = find
        .text(engine == 'codex' ? 'Codex' : 'Claude Code', findRichText: true)
        .last;
    await tester.ensureVisible(choice);
    await tester.tap(choice);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.text('options'));
    await tester.pump(const Duration(milliseconds: 300));
    expect(
      find.text(engine == 'codex' ? 'OpenAI' : 'Anthropic'),
      findsOneWidget,
    );
    if (engine == 'codex') expect(find.text('account'), findsOneWidget);
    return key;
  }

  for (final engine in ['claude', 'codex']) {
    testWidgets('new, $engine options', skip: skip, (tester) async {
      final key = await expandedNew(tester, engine);
      await shoot(tester, key, '4f-new-$engine-options');
    });
  }

  testWidgets('new, models', skip: skip, (tester) async {
    final key = await expandedNew(tester, 'codex');
    await tester.tap(find.text('model'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await shoot(tester, key, '4g-new-models');
  });

  testWidgets('settings', skip: skip, (tester) async {
    final key = await pumpScreen(tester, SettingsPage(notifier: notifier));
    await shoot(tester, key, '5-settings');
  });

  testWidgets('settings, light', skip: skip, (tester) async {
    final before = (
      grid.AppTheme.brightness.value,
      grid.AppTheme.palette.value,
    );
    addTearDown(() {
      grid.AppTheme.brightness.value = before.$1;
      grid.AppTheme.palette.value = before.$2;
    });
    grid.AppTheme.brightness.value = Brightness.light;
    grid.AppTheme.palette.value = HarnessPalette.paper;
    final key = await pumpScreen(tester, SettingsPage(notifier: notifier));
    await shoot(tester, key, '5-settings-light');
  });

  // Settings ▸ Accounts (#5661): two computers with one account between them, one away and one on an older Harness.
  for (final (name, brightness, then) in [
    ('5b-accounts', Brightness.dark, null),
    ('5b-accounts-light', Brightness.light, null),
    ('5b-accounts-end', Brightness.dark, 'scroll'),
    ('5c-accounts-sheet', Brightness.dark, 'tap'),
  ]) {
    testWidgets('settings, $name', skip: skip, (tester) async {
      final before = (
        grid.AppTheme.brightness.value,
        grid.AppTheme.palette.value,
      );
      addTearDown(() {
        grid.AppTheme.brightness.value = before.$1;
        grid.AppTheme.palette.value = before.$2;
      });
      grid.AppTheme.brightness.value = brightness;
      if (brightness == Brightness.light) {
        grid.AppTheme.palette.value = HarnessPalette.paper;
      }
      final at = DateTime.now().subtract(const Duration(minutes: 1));
      final resetsAt = at.add(
        const Duration(hours: 3, minutes: 12, seconds: 30),
      );
      final work = [windowJson(61, at: at, resetsAt: resetsAt)];
      final rig = (await tester.runAsync(() async {
        final rig = viewerApp();
        rig.api.onMachines = () async => [
          remoteMachine('m', name: 'Mac Studio'),
          remoteMachine('n', name: 'MacBook Pro'),
          remoteMachine('old', name: 'Mini'),
          remoteMachine('off', name: 'Office PC', status: 'offline'),
        ];
        FakeAccounts(
          {
            'claude': [
              accountJson(
                'system',
                usage: [
                  windowJson(
                    84,
                    at: at.subtract(const Duration(hours: 2)),
                    resetsAt: resetsAt,
                  ),
                ],
              ),
              accountJson('work', number: 1, name: 'Work', usage: work),
              accountJson(
                'side',
                number: 2,
                name: 'Side projects',
                limitedUntil: resetsAt,
              ),
              accountJson('third', number: 3, state: 'out'),
            ],
            'codex': [accountJson('codex', state: 'apiKey')],
          },
          newAgents: {'claude': 'work'},
        ).serve(rig.conn('m'));
        FakeAccounts(
          {
            'claude': [
              accountJson('n-system', state: 'out'),
              accountJson('n-work', key: 'key-work', number: 1, name: 'Work'),
            ],
          },
          newAgents: {'claude': 'n-work'},
        ).serve(rig.conn('n'));
        await rig.app.bootstrap();
        await settle();
        for (final id in ['m', 'n', 'old']) {
          rig.app.connectionStatusForTest(id, ConnectionStatus.connected);
        }
        await settle();
        return rig;
      }))!;
      addTearDown(rig.app.dispose);
      final key = await pumpScreen(
        tester,
        Scaffold(body: SettingsPage(notifier: rig.app)),
        brightness: brightness,
      );
      await tester.tap(find.text('Accounts'));
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 150));
      }
      if (then != null) {
        then == 'tap'
            ? await tester.tap(find.text('Side projects'))
            : await tester.drag(find.text('Mini'), const Offset(0, -900));
        for (var i = 0; i < 6; i++) {
          await tester.pump(const Duration(milliseconds: 150));
        }
      }
      await shoot(tester, key, name);
    });
  }

  // A tab another account shared (#5592), on the phone shell as the click-through test drives it
  // (`shared_tab_click_through_test.dart`): Pat's own computer `m` running `Notes`; Ann's tab
  // "Launch" on her computer `om`, `Plan launch` (Can view) and `Fix login` (Can control), carried
  // by `m` through the fake dial.
  group('shared tab', () {
    // memberDeskTabId of Ann's tab, as `shared_tab_test.dart` derives it.
    const launchId = '184d7473a93163bdad62494806ed222b';

    Map<String, Object?> grant(
      String agentId,
      String name,
      String permission,
    ) => {
      'id': 'grant-$agentId',
      'agentId': agentId,
      'name': name,
      'engine': 'claude',
      'ownerPublicKey': '${'A' * 43}=',
      'expiresAt': '2027-01-15T00:00:00.000Z',
      'permission': permission,
    };

    Map<String, Object?> shares({String status = 'running'}) => {
      'machines': [
        {
          'machineId': 'om',
          'name': 'Ann Mac',
          'authMode': 'remote',
          'status': status,
          'shared': true,
          'ownerName': 'Ann',
          'shares': [
            grant('x', 'Fix login', 'write'),
            grant('y', 'Plan launch', 'read'),
          ],
        },
      ],
    };

    final desk = {
      'revision': 3,
      'tabs': [
        {
          'id': 'w',
          'name': 'Work',
          'nameIsCustom': true,
          'panes': [
            {'machineId': 'm', 'agentId': 'a'},
          ],
        },
        {
          'id': launchId,
          'name': 'Launch',
          'nameIsCustom': true,
          'panes': [
            {'machineId': 'om', 'agentId': 'y'},
            {'machineId': 'om', 'agentId': 'x'},
          ],
        },
      ],
    };

    /// The owner's Claude Code, asking, at the phone's width.
    const question =
        '\x1b[H\x1b[2J\x1b[1m⏺\x1b[0m The login test fails on a stale\r\n'
        '  session cookie. I\'ll clear it in setUp.\r\n'
        '\r\n'
        '\x1b[32m⏺\x1b[0m \x1b[1mUpdate\x1b[0m(test/login_test.dart)\r\n'
        '  ⎿  Updated with \x1b[32m3\x1b[0m additions\r\n'
        '\r\n'
        ' \x1b[1mBash command\x1b[0m\r\n'
        '   flutter test test/login_test.dart\r\n'
        ' Do you want to proceed?\r\n'
        ' \x1b[36m❯ 1. Yes\x1b[0m\r\n'
        '   2. No\r\n'
        '\r\n'
        ' \x1b[2mEsc to cancel · Enter to confirm\x1b[0m';

    late ViewerRig rig;
    late _Backend backend;
    late shared.FakeSharedDial dial;
    late List<shared.ScriptedConn> windows;

    Future<void> flush(WidgetTester tester) async {
      for (var i = 0; i < 20; i++) {
        await tester.pump(Duration.zero);
      }
    }

    Future<void> frames(WidgetTester tester) async {
      for (var i = 0; i < 8; i++) {
        await tester.pump(const Duration(milliseconds: 150));
      }
    }

    /// Pat's phone launched over [storage], signed in, `m` up, the desk read, and the shell drawn
    /// on [phone]. The shares answer when [sharesAnswer] does.
    Future<GlobalKey> launch(
      WidgetTester tester,
      _Phone phone, {
      MemoryKeyValueStore? storage,
      Future<Object> Function()? sharesAnswer,
    }) async {
      // The shell's own mic: its plugin's channel answers nothing, so nothing records. The
      // render's real-async steps would otherwise let its missing plugin fail the test.
      const record = MethodChannel('com.llfbandit.record/messages');
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(record, (_) async => null);
      addTearDown(() => messenger.setMockMethodCallHandler(record, null));
      dial = shared.FakeSharedDial();
      windows = [];
      rig = viewerApp(
        storage:
            storage ??
            (MemoryKeyValueStore()
              ..values['phone_last_agent_v1'] = jsonEncode({
                'machineId': 'm',
                'agentId': 'a',
              })),
        sharedWindowDial:
            (
              machineId, {
              required onEvent,
              required onStatus,
              required onBinary,
            }) {
              final conn = dial(
                machineId,
                onEvent: onEvent,
                onStatus: onStatus,
                onBinary: onBinary,
              );
              windows.add(conn as shared.ScriptedConn);
              return conn;
            },
      );
      rig.app
        ..deafMachineListInterval = const Duration(days: 1)
        ..asleepMachineListInterval = const Duration(days: 1)
        ..asleepMachinesListInterval = const Duration(days: 1)
        ..noMachineListInterval = const Duration(days: 1);
      rig.app.api = ApiClient(
        config: const AppConfig(apiBaseUrl: 'https://api.invalid'),
        session: AuthSession(storage: MemoryKeyValueStore()),
        auth: _Tokens(),
        httpClientAdapter: backend = _Backend({
          '/api/auth/me': () async => {
            'user': {'id': 'u1', 'email': 'pat@example.com', 'name': 'Pat'},
          },
          '/api/machines': () async => {
            'machines': [
              {
                'machineId': 'm',
                'authMode': 'remote',
                'name': 'Pat Mac',
                'status': 'online',
              },
            ],
          },
          '/api/harness-shares': sharesAnswer ?? () async => shares(),
          '/api/desk': () async => desk,
        }),
      );
      final own = rig.conn('m').answers;
      own['agents_list'] = (_) => {
        'agents': [agentJson('a', name: 'Notes')],
      };
      own['terminal_capabilities'] = (_) => capabilities();
      unawaited(rig.app.bootstrap());
      await flush(tester);
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await flush(tester);
      unawaited(rig.app.deskSyncForTest());
      await flush(tester);
      final key = await pumpScreen(
        tester,
        PhoneShell(notifier: rig.app),
        phone: phone,
      );
      await frames(tester);
      return key;
    }

    /// The screen written to [name], then the app and every timer it left gone inside the test.
    Future<void> shootShared(
      WidgetTester tester,
      GlobalKey key,
      String name,
    ) async {
      await shoot(tester, key, name);
      rig.app.dispose();
      await tester.pump(const Duration(minutes: 1));
    }

    Future<void> openFind(WidgetTester tester) async {
      await tester.dragFrom(
        tester.getCenter(find.byType(TerminalPage).first) -
            const Offset(120, 0),
        const Offset(300, 0),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
    }

    Future<void> tapChip(WidgetTester tester, String name) async {
      await tester.tap(
        find.descendant(
          of: find.byType(DeskTabFilterBar),
          matching: find.text(name),
        ),
      );
      // Past the chips' fade to their new colours.
      await frames(tester);
    }

    /// The owner's terminal answering the last open through the window: [watching] while [heldBy]
    /// drives it, [readOnly] for a read share, and its first screen.
    Future<void> ownerAnswers(
      WidgetTester tester, {
      bool watching = false,
      bool readOnly = false,
      Map<String, dynamic>? heldBy,
    }) async {
      final conn = windows.last;
      final open = conn.frames.lastWhere((f) => f.$1 == 'terminal_open').$2;
      final streamId = newStreamId();
      unawaited(
        conn.event('terminal_ready', {
          'requestId': open['requestId'],
          'agentId': open['agentId'],
          'protocolVersion': TerminalSession.protocolVersion,
          'streamId': streamId,
          if (watching || readOnly) 'readOnly': true,
          'heldBy': ?heldBy,
        }),
      );
      await tester.pump();
      unawaited(
        conn.onBinary(
          encodeTerminalLocal(
            TerminalBinaryFrame(
              kind: TerminalBinaryKind.keyframe,
              streamId: streamId,
              seq: 0,
              bytes: Uint8List.fromList(utf8.encode(question)),
              compressed: false,
              cols: 42,
              rows: 24,
            ),
          )!,
        ),
      );
      await tester.pump(const Duration(milliseconds: 50));
      await frames(tester);
    }

    /// [name] in Ann's tab, opened from Find as a person does, and carried by `m`.
    Future<void> openShared(
      WidgetTester tester,
      String name, {
      bool relayRead = false,
    }) async {
      await openFind(tester);
      await tapChip(tester, 'Launch');
      await tester.tap(
        find
            .descendant(
              of: find.byType(TerminalSearchOverlay),
              matching: find.text(name, findRichText: true),
            )
            .first,
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await frames(tester);
      windows.last.up();
      await tester.pump();
      windows.last.answer(readOnly: relayRead);
      await tester.pump(const Duration(milliseconds: 100));
    }

    /// Ann's computer sleeps: its window says so, and so do the shares.
    Future<void> ownerAway(WidgetTester tester) async {
      unawaited(
        windows.single.event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}),
      );
      backend.routes['/api/harness-shares'] = () async =>
          shares(status: 'offline');
      unawaited(
        push(rig, 'm', 'machines_changed', {'reason': 'harness_shares'}),
      );
      await flush(tester);
      await frames(tester);
    }

    for (final phone in [_iPhone, _android]) {
      final size = phone.name;

      testWidgets('shared tab, find, $size', skip: skip, (tester) async {
        final key = await launch(tester, phone);
        await openFind(tester);
        await tapChip(tester, 'Launch');
        await shootShared(tester, key, '5592-1-find-$size');
      });

      testWidgets('shared tab, view only, $size', skip: skip, (tester) async {
        final key = await launch(tester, phone);
        await openShared(tester, 'Plan launch', relayRead: true);
        await ownerAnswers(tester, readOnly: true);
        await shootShared(tester, key, '5592-2-view-only-$size');
      });

      testWidgets('shared tab, controlling, $size', skip: skip, (tester) async {
        final key = await launch(tester, phone);
        await openShared(tester, 'Fix login');
        await ownerAnswers(tester);
        // A tap on the held terminal raises the keyboard; the key bar rides on it.
        await tester.tap(find.byType(TerminalView).first);
        await tester.pump(const Duration(milliseconds: 300));
        tester.view.viewInsets = FakeViewPadding(bottom: 336 * phone.ratio);
        addTearDown(tester.view.resetViewInsets);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        await shootShared(tester, key, '5592-3-controlling-$size');
      });

      testWidgets('shared tab, watching, $size', skip: skip, (tester) async {
        final key = await launch(tester, phone);
        await openShared(tester, 'Fix login');
        await ownerAnswers(
          tester,
          watching: true,
          heldBy: {'kind': 'desktop', 'name': 'Ann Mac'},
        );
        await shootShared(tester, key, '5592-4-watching-$size');
      });

      testWidgets('shared tab, owner away, $size', skip: skip, (tester) async {
        final key = await launch(tester, phone);
        await openShared(tester, 'Fix login');
        await ownerAnswers(tester);
        await ownerAway(tester);
        await shootShared(tester, key, '5592-5-owner-away-$size');
      });

      testWidgets('shared tab, no own computer, $size', skip: skip, (
        tester,
      ) async {
        final key = await launch(tester, phone);
        await openShared(tester, 'Fix login');
        await ownerAnswers(tester);
        // Pat's computer goes offline: the relay says so on both its connections.
        unawaited(push(rig, 'm', 'node_status', {'online': false}));
        unawaited(windows.single.event('node_status', {'online': false}));
        await flush(tester);
        await frames(tester);
        await shootShared(tester, key, '5592-6-no-own-computer-$size');
      });

      testWidgets('shared tab, dimmed chip, $size', skip: skip, (tester) async {
        final key = await launch(tester, phone);
        await openShared(tester, 'Fix login');
        await ownerAnswers(tester);
        await ownerAway(tester);
        await openFind(tester);
        await tapChip(tester, 'All');
        await shootShared(tester, key, '5592-7-dimmed-chip-$size');
      });

      testWidgets('shared tab, cold start, $size', skip: skip, (tester) async {
        final held = Completer<Object>();
        final key = await launch(
          tester,
          phone,
          storage: MemoryKeyValueStore()
            ..values['phone_last_agent_v1'] = jsonEncode({
              'machineId': 'm',
              'agentId': 'a',
            })
            ..values['phone_last_tab_v1'] = launchId,
          sharesAnswer: () => held.future,
        );
        // Ann's tab picked before her shares answer: loading, not dimmed or unreachable.
        await openFind(tester);
        await tapChip(tester, 'Launch');
        await shoot(tester, key, '5592-8-loading-$size');
        // The shares answer before the app goes, so no read is left waiting.
        held.complete(shares());
        await flush(tester);
        rig.app.dispose();
        await tester.pump(const Duration(minutes: 1));
      });
    }
  });
}

class _MemoryStore implements LocalKeyValueStore {
  final _values = <String, String>{};

  @override
  Future<String?> read(String key) async => _values[key];

  @override
  Future<void> write(String key, String value) async => _values[key] = value;

  @override
  Future<void> delete(String key) async => _values.remove(key);
}

class _Tokens implements AccessTokenSource {
  @override
  Future<String> accessToken({bool force = false, String? failedToken}) async =>
      'synthetic-token';
}

/// The backend's routes answered in-process, after the real API client's serialization: a path
/// with no answer answers empty.
class _Backend implements HttpClientAdapter {
  _Backend(this.routes);

  final Map<String, Future<Object> Function()> routes;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    await requestStream?.drain<void>();
    final data = await routes[options.uri.path]?.call() ?? <String, Object?>{};
    return ResponseBody.fromString(
      jsonEncode({'success': true, 'data': data}),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}
