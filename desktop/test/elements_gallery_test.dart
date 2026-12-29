import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_lines.dart'
    show
        accountName,
        heldLine,
        kRemove,
        kRemoving,
        kSwitch,
        removeError,
        removeLine,
        removeTitle,
        staysLine;
import 'package:harness/accounts/account_note.dart';
import 'package:harness/accounts/accounts_models.dart'
    show AccountEngine, EngineAccount, EngineAccounts, MoveAll, SwitchWhy;
import 'package:harness/accounts/account_sign_in.dart';
import 'package:harness/accounts/redirect_catcher.dart';
import 'package:harness/agent_messages/agent_messages.dart';
import 'package:harness/agent_messages/agent_messages_view.dart';
import 'package:harness/agent_messages/pane_message_mark.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/browser/browser_panel.dart';
import 'package:harness/browser/browser_settings.dart';
import 'package:harness/browser/browser_settings_page.dart';
import 'package:harness/browser/browser_setup_dialog.dart';
import 'package:harness/browser/browser_stream.dart';
import 'package:harness/connectors/connectors_controller.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/engine_availability.dart';
import 'package:harness/core/models.dart';
import 'package:harness/measurement/product_measurement.dart';
import 'package:harness/measurement/setup_usage_choice.dart';
import 'package:harness/models/model_search_catalog.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/settings/experimental_features.dart';
import 'package:harness/settings/sections/accounts/account_menu.dart';
import 'package:harness/settings/sections/accounts/account_row.dart'
    show MoveProgress;
import 'package:harness/settings/sections/accounts/accounts_screen.dart';
import 'package:harness/settings/sections/accounts/sign_in_panel.dart';
import 'package:harness/settings/sections/connectors_section.dart';
import 'package:harness/widgets/notification_inbox.dart';
import 'package:harness/devices/device_app.dart';
import 'package:harness/devices/device_app_offer.dart';
import 'package:harness/devices/device_app_row.dart';
import 'package:harness/devices/devices_controller.dart';
import 'package:harness/devices/devices_screen.dart';
import 'package:harness/devices/eye_page.dart';
import 'package:harness/sharing/share_harness_dialog.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/theme/app_type.dart';
import 'package:harness/shared/theme/status_line_style.dart';
import 'package:harness/shared/theme/workspace_bar_style.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/clone_pane.dart';
import 'package:harness/state/close_children.dart';
import 'package:harness/state/new_harness.dart';
import 'package:harness/state/dial_status.dart';
import 'package:harness/state/harness_share_status.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/pending_question.dart';
import 'package:harness/state/sent_message_words.dart';
import 'package:harness/state/swarm_search.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/state/account_devices.dart' show DeviceConflict;
import 'package:harness/state/workspace_pane_account.dart';
import 'package:harness/terminal/terminal_theme.dart';
import 'package:harness/terminal/terminal_theme_store.dart';
import 'package:harness/terminal/terminal_typography.dart';
import 'package:harness/usage/models_menu_controller.dart';
import 'package:harness/usage/usage_account_key.dart';
import 'package:harness/viewer/device_history.dart';
import 'package:harness/widgets/about_tim_dialog.dart';
import 'package:harness/widgets/clone_pane_view.dart';
import 'package:harness/widgets/close_children_dialog.dart';
import 'package:harness/widgets/copied_chip.dart';
import 'package:harness/widgets/desk_sync_snack_bar.dart';
import 'package:harness/widgets/desktop_chrome.dart';
import 'package:harness/widgets/desktop_prompt_surface.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/engine_identity.dart' show kTerminalEngine;
import 'package:harness/widgets/terminal_composer.dart';
import 'package:harness/widgets/account_device_history.dart';
import 'package:harness/widgets/device_app_band.dart';
import 'package:harness/widgets/machine_picker_extras.dart'
    show DeviceConflictLine;
import 'package:harness/widgets/layout_palette.dart';
import 'package:harness/widgets/new_harness_form.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:harness/widgets/pane_list.dart';
import 'package:harness/widgets/sent_message_line.dart';
import 'package:harness/widgets/swarm_switcher.dart';
import 'package:harness/widgets/web_pane_panel.dart';
import 'package:harness/widgets/workspace_accounts_menu.dart';
import 'package:harness/widgets/workspace_share_button.dart';
import 'package:harness/widgets/workspace_status_line.dart';
import 'package:harness/widgets/workspace_subscription_usage.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:harness/widgets/pane_header_text_button.dart';

import 'support/device_app.dart';
import 'support/devices_app.dart';
import 'support/fake_browser_view.dart';
import 'support/memory_key_value_store.dart';
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

/// The elements gallery (desktop-design-system.md, Elements gallery): each
/// element drawn in light and dark, each section against its own checked-in
/// image, `test/goldens/elements/<section>-<light|dark>.png`, so a pull request
/// that changes one element changes only its section's two images. A new or
/// changed element updates the doc and this gallery in the same pull request.
///
/// Update the images with
/// `flutter test --no-pub --update-goldens test/elements_gallery_test.dart`
/// and look at them before committing.
void main() {
  late GoldenFileComparator previous;
  setUpAll(() async {
    // One font file on every host, so the images match on macOS, Linux and
    // Windows; text is set in the bundled Roboto Mono, icons in Lucide.
    final mono = rootBundle.load('assets/fonts/roboto-mono/RobotoMono.ttf');
    for (final family in {AppType.sansFamily, terminalFontFamily, 'Roboto'}) {
      await (FontLoader(family)..addFont(mono)).load();
    }
    await (FontLoader('packages/lucide_icons_flutter/Lucide400')..addFont(
          rootBundle.load(
            'packages/lucide_icons_flutter/assets/build_font/LucideVariable-w400.ttf',
          ),
        ))
        .load();
    previous = goldenFileComparator;
    goldenFileComparator = _NearlyComparator(
      (previous as LocalFileComparator).basedir.resolve(
        'elements_gallery_test.dart',
      ),
    );
  });
  tearDownAll(() => goldenFileComparator = previous);

  for (final brightness in Brightness.values) {
    testWidgets(
      'every element matches its section\'s image in ${brightness.name}',
      (tester) async {
        final end = await _show(tester, brightness);
        final sections = _sections();
        expect(sections, isNotEmpty);
        final words = _words(tester);
        // Every section is compared, so one run names every image that moved.
        final problems = <String>[];
        for (final id in sections) {
          // It holds the New Harness form, which has its own layout on Windows; the image is the
          // Mac's (#6047).
          if (Platform.isWindows && id == 'models-accounts') continue;
          final section = find.byKey(_Gallery.section(id));
          (goldenFileComparator as _NearlyComparator).words = _within(
            words,
            tester.getRect(section),
          );
          try {
            await expectLater(
              section,
              matchesGoldenFile(_image(id, brightness)),
            );
          } on TestFailure catch (e) {
            problems.add(e.message ?? id);
          }
        }
        await tester.pumpWidget(const SizedBox());
        await end();
        expect(problems, isEmpty);
      },
    );
  }

  // A picture still decoding when a section's image is taken is missing from
  // it, as a List row's engine mark once was on a busy runner (#5373).
  testWidgets('a picture that decodes late is drawn in the first frame', (
    tester,
  ) async {
    final bundle = _LateIcons();
    await _decodePictures(tester, bundle);
    await tester.pumpWidget(
      DefaultAssetBundle(
        bundle: bundle,
        child: const Center(
          child: Image(image: AssetImage('assets/engine-icons/codex.png')),
        ),
      ),
    );
    expect(tester.widget<RawImage>(find.byType(RawImage)).image, isNotNull);
  });

  // A renamed or removed section would leave its old images behind, compared by nothing.
  testWidgets('the images are exactly the sections\' images', (tester) async {
    final end = await _show(tester, Brightness.light);
    final images = {
      for (final f in Directory('test/goldens/elements').listSync())
        if (f.path.endsWith('.png'))
          'goldens/elements/${f.uri.pathSegments.last}',
    };
    expect(images, {
      for (final id in _sections())
        for (final brightness in Brightness.values) _image(id, brightness),
    });
    await tester.pumpWidget(const SizedBox());
    await end();
  });
}

/// Decodes the pictures the gallery draws from [bundle] in real time, before
/// its first frame, so each is in the image cache when a widget asks for it. A
/// decode begun in the test's fake time can still be on its way when a
/// section's image is taken, and the image would miss its picture.
Future<void> _decodePictures(WidgetTester tester, AssetBundle bundle) async {
  await tester.runAsync(() async {
    final assets = await AssetManifest.loadFromAssetBundle(bundle);
    await Future.wait([
      for (final picture in [
        // The About box's icon.
        'assets/app_icon.png',
        // The device cards' photographs.
        'assets/devices/harness-front.webp',
        'assets/devices/harness-square.png',
        // The Connections cards' marks.
        'assets/connector-icons/linear.png',
        'assets/connector-icons/notion.png',
        // Every engine's mark: a List row and a pane header draw them. All of
        // them decode in about a tenth of a second.
        for (final asset in assets.listAssets())
          if (asset.startsWith('assets/engine-icons/') &&
              asset.endsWith('.png'))
            asset,
      ])
        _decoded(AssetImage(picture), bundle),
    ]);
  });
}

/// Completes once [image] is decoded from [bundle], as a widget at one device
/// pixel per point would ask for it; the image cache keeps it.
Future<void> _decoded(ImageProvider image, AssetBundle bundle) {
  final done = Completer<void>();
  final stream = image.resolve(
    ImageConfiguration(bundle: bundle, devicePixelRatio: 1),
  );
  late final ImageStreamListener listener;
  listener = ImageStreamListener(
    (_, _) {
      stream.removeListener(listener);
      done.complete();
    },
    onError: (error, stack) {
      stream.removeListener(listener);
      done.completeError(error, stack);
    },
  );
  stream.addListener(listener);
  return done.future;
}

/// Hands an engine mark's bytes over a turn of the real event loop late, as a
/// busy computer does.
class _LateIcons extends CachingAssetBundle {
  @override
  Future<ByteData> load(String key) => key.startsWith('assets/engine-icons/')
      ? rootBundle.load(key).then((b) => Zone.root.run(() => Future(() => b)))
      : rootBundle.load(key);
}

/// The gallery's sections on screen, in order.
List<String> _sections() => [
  for (final e in find.byType(RepaintBoundary).evaluate())
    if (e.widget.key case ValueKey<String>(:final value)
        when value.startsWith(_Gallery.sectionPrefix))
      value.substring(_Gallery.sectionPrefix.length),
];

/// A section's image in [brightness], relative to the test folder.
String _image(String id, Brightness brightness) =>
    'goldens/elements/$id-${brightness.name}.png';

/// Shows the gallery. The caller calls what it returns before the test ends:
/// it disposes the pane marks' controller and ends the List's turn and app,
/// which ends their timers.
Future<Future<void> Function()> _show(
  WidgetTester tester,
  Brightness brightness,
) async {
  final old = grid.AppTheme.brightness.value;
  final oldPalette = grid.AppTheme.palette.value;
  // A palette carries its brightness, as the app's does: pane chrome reads it.
  grid.AppTheme.palette.value = grid.AppTheme.paletteFor(brightness);
  grid.AppTheme.brightness.value = brightness;
  addTearDown(() {
    grid.AppTheme.brightness.value = old;
    grid.AppTheme.palette.value = oldPalette;
  });
  // Faye's Browser settings, as her computer keeps them, and her running browser's screen.
  final browserApp = _BrowserSettingsApp();
  addTearDown(browserApp.dispose);
  WebPanePanel.webviewAvailableForTest = true;
  addTearDown(() => WebPanePanel.webviewAvailableForTest = null);
  // The device app's offer, in each state its band and its Devices row draw.
  Future<DeviceAppOffer> offer(
    DeviceAppOfferState state, [
    DeviceAppInstallStep? step,
  ]) async {
    final fixture = await DeviceAppFixture.inState(state, step: step);
    addTearDown(fixture.offer.dispose);
    return fixture.offer;
  }

  final deviceAppBands = [
    await offer(DeviceAppOfferState.offer),
    await offer(DeviceAppOfferState.installing),
    await offer(DeviceAppOfferState.failed, DeviceAppInstallStep.download),
  ];
  final deviceAppRows = [
    await offer(DeviceAppOfferState.offer),
    await offer(DeviceAppOfferState.installing),
    await offer(DeviceAppOfferState.failed, DeviceAppInstallStep.checksum),
    await offer(DeviceAppOfferState.failed, DeviceAppInstallStep.open),
    await offer(DeviceAppOfferState.notRunning),
  ];
  // Device history's rows: removed by a new device, left before anyone looked, both, and a plain one.
  DevLogHistoryRow historyRow(
    int seq,
    String op,
    String label, {
    String? by,
    bool left = false,
  }) => DevLogHistoryRow(
    seq: seq,
    op: op,
    pub: label,
    kind: 'viewer',
    machineId: '',
    label: label,
    fingerprint: 'AAAA·BBBB·CCCC·DDDD',
    previousLabel: null,
    by: by == null
        ? null
        : DevLogHistoryBy(
            pub: by,
            label: by,
            fingerprint: 'E2FB·0DF5·5FD8·E6C7',
          ),
    at: DateTime(2026, 12, 26, 14, 5).millisecondsSinceEpoch,
    thisDevice: false,
    afterJoin: true,
    pending: left,
    active: false,
    whileFrozen: false,
  );
  final historyRows = [
    historyRow(8, 'removed', 'iPad', by: 'Pixel'),
    historyRow(7, 'signedOut', 'Old phone', left: true),
    historyRow(6, 'removed', 'Work Mac', by: 'Pixel', left: true),
    historyRow(5, 'removed', 'Tablet', by: 'MacBook'),
  ];
  final deviceHistoryApp = FakeDevicesApp()
    ..history = DeviceLogHistory(
      complete: true,
      rows: historyRows,
      red: {historyRows[0], historyRows[2]},
    );
  addTearDown(deviceHistoryApp.dispose);
  // A long question of an agent with a long name, a dialog and an account at its
  // limit, then a failed result and a finished one, unread: the inbox's header
  // offers Mark read before its ×.
  final inboxApp = createApp(
    connected: true,
    connectionForTest: _AccountsDaemon.new,
  );
  addTearDown(inboxApp.dispose);
  await inboxApp.handleEventForTest('m', {
    'type': 'agent_synced',
    'payload': {
      'agent': {
        'id': 'a2',
        'name': 'Agent 2',
        'engine': 'claude',
        'terminal': {'available': true},
        'accountState': _accountStates['choice'],
      },
    },
  });
  for (final (agentId, payload) in [
    (
      'a3',
      {
        'requestId': 'dialog',
        'questions': const [],
        'dialog': 'trust',
        'line': 'Trust this folder?',
      },
    ),
    (
      'a4',
      {
        'requestId': 'question',
        'questions': const [
          {
            'q':
                'Which port should the server use when the old one is taken '
                'by another service?',
            'options': ['3000', '8080'],
          },
        ],
      },
    ),
  ]) {
    await inboxApp.handleEventForTest('m', {
      'type': 'commander_question',
      'agentId': agentId,
      'payload': payload,
    });
  }
  inboxApp.stateOf('m')!
    ..agents = [
      for (final agent in inboxApp.stateOf('m')!.agents)
        agent.id == 'a4'
            ? agent.copyWith(name: 'Move the photographs to the new server')
            : agent,
    ]
    ..localProjects = const {
      'a4': AgentProject(name: 'harness', cwd: '/work/harness', branch: 'main'),
    };
  inboxApp.agentUnread.mark('m', 'a0', AlertKind.failed);
  inboxApp.agentUnread.mark('m', 'a1', AlertKind.done);
  final paneApp = createApp();
  addTearDown(paneApp.dispose);
  // Plain shells: no host offers a shell a Browser, so their headers draw the
  // same on every host. An agent's header has the globe on macOS and Linux
  // only (`browserOffered`), and the gallery's images are compared on all three.
  paneApp.machineStates['m']!
    ..nodeOnline = true
    ..agents = [
      for (var i = 0; i < 4; i++)
        Agent(
          id: 'a$i',
          name: 'Agent $i',
          engine: kTerminalEngine,
          terminalAvailable: true,
        ),
    ];
  for (var i = 0; i < 4; i++) {
    paneApp.adoptSessionForTest(
      terminal('a$i', [])..engineId = kTerminalEngine,
    );
  }
  paneApp.setPreset(4, PanePreset.quad);
  // Sized by hand, so the area keeps its tiles' floor across as well as down.
  paneApp.activeSwarm.savePaneSizes(
    '4:manual',
    PaneArrangement(PanePreset.quad.tilesFor(4)),
  );
  // Main left past 20 panes: 21 plain shells, signed out, as a tab past the
  // desk's arranged 20 draws it whatever the desk's cap.
  final wideApp = createApp();
  addTearDown(wideApp.dispose);
  wideApp.machineStates['m']!
    ..nodeOnline = true
    ..agents = [
      for (var i = 0; i < 21; i++)
        Agent(
          id: 'w$i',
          name: 'Agent $i',
          engine: kTerminalEngine,
          terminalAvailable: true,
        ),
    ];
  final widePanes = [
    for (var i = 0; i < 21; i++)
      wideApp.adoptSessionForTest(
        terminal('w$i', [])..engineId = kTerminalEngine,
      ),
  ];
  wideApp.setPreset(21, PanePreset.mainAndGrid);
  wideApp.focusPane(widePanes.first.id);
  // A message from lead to api, a harness's keys in web's pane, and ops
  // stopped by the rate limit, each as its daemon's frame tells it. The marks
  // last longer than the test.
  // Another computer's link down a moment (#6196): its pane was typed into and
  // said Not sent; its composer keeps the message the link took, marked so.
  final gapApp = createApp();
  addTearDown(gapApp.dispose);
  gapApp.machineStates['m']!
    ..nodeOnline = true
    ..agents = const [
      Agent(
        id: 'a0',
        name: 'Agent 0',
        engine: kTerminalEngine,
        terminalAvailable: true,
      ),
    ];
  final gapSession =
      TerminalSession(
          machineId: 'm',
          agentId: 'a0',
          agentName: 'Agent 0',
          engineId: kTerminalEngine,
          // Only the message is lost: the link falls as it is sent.
          send: (type, _) async => type != 'message',
          sendBinary: (_) async => true,
        )
        ..status = TerminalSessionStatus.controlling
        ..streamId = 'stream-gap';
  final gapPane = gapApp.adoptSessionForTest(gapSession);
  gapApp.toggleComposer(gapPane.id);
  final paneMarks = AgentMessagesController(
    read: () async => null,
    request: (_, _) async => const {},
    nameOf: (_, agentId) => agentId,
    // The tab strip names tab app: the message between tabs comes from it.
    tabNames: () => const {'app': 'app'},
    markLife: const Duration(days: 1),
  );
  paneMarks
    ..handleEvent({
      'tabId': 'tab',
      'messageId': 'm1',
      'from': {'machineId': 'm', 'agentId': 'lead'},
      'to': [
        {'machineId': 'm', 'agentId': 'api', 'state': 'queued'},
      ],
    })
    ..handleEvent({
      'tabId': 'tab',
      'messageId': 'm2',
      'from': {'machineId': 'm', 'agentId': 'lead'},
      'to': [
        {'machineId': 'm', 'agentId': 'web', 'state': 'delivered'},
      ],
      'keys': ['2', 'Enter'],
    })
    ..handleEvent({
      'limited': {'machineId': 'm', 'agentId': 'ops'},
    });
  final (listApp, listClock) = await _listApp();
  // Settings ▸ Connectors' cards, as the computer lists them: one connected, one to sign in to again, and a custom
  // server to sign in to again.
  final connectorsApp = createApp();
  addTearDown(connectorsApp.dispose);
  final connectors = _ConnectorCards(connectorsApp);
  addTearDown(connectors.dispose);
  final listBrowserApps = [
    _listBrowserApp(null),
    _listBrowserApp((width: 1920, height: 1080)),
  ];
  // This computer, where Builder08 runs and the warning is read.
  final closeApp = createApp();
  addTearDown(closeApp.dispose);
  closeApp.stateOf('m')!.localOnly = true;
  final accountsApp = _accountsApp();
  addTearDown(accountsApp.dispose);
  for (final MapEntry(key: agent, value: state) in _accountStates.entries) {
    await accountsApp.handleEventForTest('m', {
      'type': 'agent_synced',
      'payload': {
        'agent': {
          'id': agent,
          'name': agent,
          'engine': _codexAgents.contains(agent) ? 'codex' : 'claude',
          'terminal': {'available': true},
          'accountState': state,
        },
      },
    });
  }
  for (final agent in const [_atMenu, _waitsAtMenu]) {
    await accountsApp.handleEventForTest('m', {
      'type': 'commander_question',
      'agentId': agent,
      'payload': {
        'requestId': 'menu',
        'questions': [
          {
            'q': 'What do you want to do?',
            'options': [
              'Stop and wait for limit to reset',
              'Wait here, then continue automatically at 3:45pm',
              'Upgrade your plan',
            ],
          },
        ],
      },
    });
  }
  await accountsApp.handleEventForTest('m', {
    'type': 'agent_synced',
    'payload': {
      'agent': {
        'id': 'builder',
        'name': 'Builder12',
        'engine': 'claude',
        'terminal': {'available': true},
      },
    },
  });
  final signIns = _signIns();
  // New Harness on Codex, its Account list open.
  final accountPickerApp = createApp(
    connectionForTest: (_) => _CodexAccountsDaemon(),
    connected: true,
  );
  addTearDown(accountPickerApp.dispose);
  accountPickerApp.gitProjectReaderForTest = (_, _) async => {'isGit': false};
  accountPickerApp.stateOf('m')!
    ..localOnly = true
    ..engines.replace(const [
      EngineAvailability(
        engine: 'codex',
        installed: true,
        supportsCodexHome: true,
      ),
    ]);
  final accountPicker = NewHarnessController(
    accountPickerApp,
    machineId: 'm',
    engine: 'codex',
    folder: '/work',
  )..useDesktopChoices(true);
  addTearDown(accountPicker.dispose);
  // This computer's usage sharing, on, before sign-in.
  final usage = ProductMeasurement(
    surface: 'desktop',
    automatic: false,
    setupStorage: MemoryKeyValueStore(),
    sendSetup: (_) async => {},
  );
  addTearDown(usage.dispose);
  await usage.setupChoiceReady;
  tester.view.devicePixelRatio = 1;
  await _decodePictures(tester, rootBundle);
  // Taller than the gallery needs: each section is its own image, so the page's height is in none of them.
  tester.view.physicalSize = const Size(760, 23200);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: grid.buildAppTheme(brightness: brightness),
      // A still spinner, so the image holds one frame.
      home: MediaQuery(
        data: const MediaQueryData(disableAnimations: true),
        child: _Gallery(
          browserApp: browserApp,
          deviceAppBands: deviceAppBands,
          deviceAppRows: deviceAppRows,
          deviceHistoryApp: deviceHistoryApp,
          paneApp: paneApp,
          wideApp: wideApp,
          inboxApp: inboxApp,
          paneMarks: paneMarks,
          gapApp: gapApp,
          listApp: listApp,
          listClock: listClock,
          listBrowserApps: listBrowserApps,
          connectorsApp: connectorsApp,
          connectors: connectors,
          closeApp: closeApp,
          accountsApp: accountsApp,
          signIns: signIns,
          accountPicker: accountPicker,
          usage: usage,
        ),
      ),
    ),
  );
  await tester.pump();
  await tester.pump();
  // The accounts come in a frame of their own. They count by the Lists' clock, which tells every List of a new minute
  // as one more listens: it hears of one here, outside a frame, as a List can't be told while one is built.
  await accountsApp.accounts.refreshAll();
  await accountsApp.experimentalFeatures.refresh();
  await accountPickerApp.accounts.refreshAll();
  paneListClock.didChangeAppLifecycleState(AppLifecycleState.resumed);
  await tester.pump();
  await tester.pump();
  // A click opens the Account list.
  await tester.tap(find.byKey(const ValueKey('new-harness-field-profile')));
  await tester.pump();
  await tester.pump();
  // The second usage row's fields, opened.
  await tester.tap(
    find.descendant(
      of: find.byKey(const ValueKey('gallery-usage-open')),
      matching: find.text('See what’s shared'),
    ),
  );
  await tester.pump();
  // The link takes the composer's message as Enter is pressed, then falls; a
  // key typed in the pane meanwhile is not sent.
  final gapField = find.descendant(
    of: find.byType(TerminalComposer),
    matching: find.byType(TextField),
  );
  await tester.enterText(gapField, 'Run the tests');
  await tester.tap(gapField);
  await tester.sendKeyEvent(LogicalKeyboardKey.enter);
  await tester.pump();
  gapSession.status = TerminalSessionStatus.error;
  gapSession.terminal.textInput('y');
  await tester.pump();
  await tester.pump();
  // Main left past 20, its right column scrolled a row and a half.
  final wide = find.byKey(const ValueKey('gallery-pane-wide'));
  final wideScroll = tester
      .widgetList<SingleChildScrollView>(
        find.descendant(of: wide, matching: find.byType(SingleChildScrollView)),
      )
      .firstWhere((view) => view.scrollDirection == Axis.vertical)
      .controller!;
  double wideTop(int i) => tester
      .getRect(
        find.descendant(
          of: wide,
          matching: find.byKey(ValueKey('pane-frame:${widePanes[i].id}')),
        ),
      )
      .top;
  final wideRow = wideTop(3) - wideTop(1);
  // Measured at half size: the area is drawn at half its size.
  wideScroll.jumpTo(wideRow * 2 * 1.5);
  await tester.pump();
  // The pane area's scrollbar thumbs fade in once their area overflows;
  // before the Stop below, so its spinner holds its first frame.
  await tester.pump(const Duration(milliseconds: 300));
  // One browser is being stopped, as a person presses its Stop; one is being
  // started and one's Start was refused, as a person presses Start.
  for (final (agent, button) in [
    ('faye-stopping', 'swarm-browser-stop'),
    ('faye-starting', 'swarm-browser-start'),
    ('faye-refused', 'swarm-browser-start'),
  ]) {
    await tester.tap(
      find.descendant(
        of: find.byKey(ValueKey('gallery-browser-$agent')),
        matching: find.byKey(ValueKey(button)),
      ),
    );
  }
  await tester.pump();
  // Share, as a person opens it: Options in two forms, Can control chosen in
  // the second, and in the third People with Lan's History open.
  Finder inShare(String id, Finder target) => find.descendant(
    of: find.byKey(ValueKey('gallery-share-$id')),
    matching: target,
  );
  for (final id in ['view', 'control']) {
    await tester.tap(
      inShare(id, find.byKey(const ValueKey('share-field-options'))),
    );
    await tester.pump();
  }
  await tester.tap(
    inShare('control', find.byKey(const ValueKey('share-field-permission'))),
  );
  await tester.pump();
  await tester.tap(
    inShare('control', find.byKey(const ValueKey('share-choice-1'))),
  );
  await tester.pump();
  await tester.tap(
    inShare('people', find.byKey(const ValueKey('share-field-people'))),
  );
  await tester.pump();
  // Lan's, the first.
  await tester.tap(inShare('people', find.text('History')).first);
  await tester.pump();
  await tester.pump();
  expect(tester.takeException(), isNull);
  return () async {
    paneMarks.dispose();
    await listApp.handleMachineEventForTest('m', {
      'type': 'turn_ended',
      'payload': {'agentId': 'a0'},
    });
    // After the turn's end, whose preview repaint it cancels.
    listApp.dispose();
    for (final app in listBrowserApps) {
      app.dispose();
    }
  };
}

/// A List tab of five harnesses on Studio and a Finder whose owner is in
/// another tab: a0, a Claude, working for 5 minutes and selected (the app
/// and its turn are the caller's to end), a1 asking for 2, a2
/// idle for 3 hours, a3 working since a time this window never saw, a4 in
/// Background for 4 minutes; and the clock its ages read, held at one moment.
Future<(AppNotifier, MinuteClock)> _listApp() async {
  const studio = Machine(
    machineId: 'm',
    authMode: MachineAuthMode.remote,
    name: 'Studio',
  );
  // a2 was last active at [idleSince]; a4's turn ended at [endedAt], a command
  // of it still running.
  List<Agent> agents([DateTime? idleSince, DateTime? endedAt]) => [
    for (var i = 0; i < 5; i++)
      Agent(
        id: 'a$i',
        name: 'Agent $i',
        engine: i == 0 ? 'claude' : 'codex',
        terminalAvailable: true,
        lastActivityAt: switch (i) {
          2 => idleSince,
          4 => endedAt,
          _ => null,
        },
        background: i == 4 ? const AgentBackground(1) : null,
      ),
  ];
  final app = createApp(connected: true);
  app.machines = [studio];
  final machine = MachineState(studio)
    ..nodeOnline = true
    ..connectionStatus = ConnectionStatus.connected
    ..agentLoadStatus = AgentLoadStatus.loaded
    ..agents = agents();
  app.machineStates['m'] = machine;
  final panes = [
    for (var i = 0; i < 5; i++) app.adoptSessionForTest(terminal('a$i', [])),
  ];
  app.setPreset(panes.length, PanePreset.list);
  app.activeSwarm.panes.add(
    TerminalPane(
      id: 9001,
      machineId: 'm',
      kind: PaneKind.finder,
      finderRoot: '/work/repo',
      ownerAgentId: 'a9',
    ),
  );
  app.focusPane(panes.first.id);
  await app.handleMachineEventForTest('m', {
    'type': 'turn_started',
    'payload': {'agentId': 'a0'},
  });
  // The turn starts now, so the moment the ages are read from follows it.
  final now = app
      .agentWorkingSince('m', 'a0')!
      .add(const Duration(minutes: 5, seconds: 10));
  machine
    ..agents = agents(
      now.subtract(const Duration(hours: 3)),
      now.subtract(const Duration(minutes: 4)),
    )
    ..processingAgentIds.add('a3')
    ..blockedAgents['a1'] = PendingQuestion(
      machineId: 'm',
      agentId: 'a1',
      requestId: 'q-a1',
      answerKey: 'Continue?',
      prompt: 'Continue?',
      options: const ['Yes', 'No'],
      multi: false,
      since: now.subtract(const Duration(minutes: 2)),
    );
  return (app, MinuteClock(now: () => now));
}

/// A List tab of two harnesses on Studio, a0 selected with its Browser
/// starting beside it: on [screen], or on none, which reads as the default
/// portrait 1080x1920. The tile is put in as the app puts it, with no frame
/// after it, so a computer that offers no Browser draws it too.
AppNotifier _listBrowserApp(({int width, int height})? screen) {
  const studio = Machine(
    machineId: 'm',
    authMode: MachineAuthMode.remote,
    name: 'Studio',
  );
  final app = createApp(connected: true);
  app.machines = [studio];
  app.machineStates['m'] = MachineState(studio)
    ..nodeOnline = true
    ..connectionStatus = ConnectionStatus.connected
    ..agentLoadStatus = AgentLoadStatus.loaded
    ..agents = [
      for (var i = 0; i < 2; i++)
        Agent(
          id: 'a$i',
          name: 'Agent $i',
          engine: 'codex',
          terminalAvailable: true,
          browser: i == 0
              ? AgentBrowser(state: 'starting', screen: screen)
              : null,
        ),
    ];
  final panes = [
    for (var i = 0; i < 2; i++) app.adoptSessionForTest(terminal('a$i', [])),
  ];
  app.setPreset(panes.length, PanePreset.list);
  app.activeSwarm.panes.add(
    TerminalPane(
      id: 9002,
      machineId: 'm',
      kind: PaneKind.browser,
      ownerAgentId: 'a0',
    ),
  );
  app.focusPane(panes.first.id);
  return app;
}

/// Share's answers for the gallery: Lan may control and has held control
/// three times today; Minh's invitation is removed, kept for its history.
Future<Map<String, dynamic>> _shareAnswer(
  String action,
  Map<String, dynamic> payload,
) async {
  final now = clock.now();
  int at(int hour, int minute) => DateTime(
    now.year,
    now.month,
    now.day,
    hour,
    minute,
  ).millisecondsSinceEpoch;
  Map<String, dynamic> person(String email, String permission) => {
    'id': email,
    'email': email,
    // Midday, so its day is the same in every time zone.
    'expiresAt': '2027-01-15T12:00:00.000Z',
    'permission': permission,
    'hasHistory': true,
  };
  return {
    'collaboration': true,
    'shares': [
      person('lan@example.com', 'write'),
      person('minh@example.com', 'read')..['removed'] = true,
    ],
    if (payload['history'] == 'lan@example.com')
      'history': {
        'id': 'lan@example.com',
        'spans': [
          {'at': at(15, 1), 'until': null, 'end': null},
          {
            'at': at(14, 2),
            'until': at(14, 30),
            'end': 'taken',
            'by': 'MacBook Pro',
          },
          {'at': at(9, 5), 'until': at(9, 40), 'end': 'released'},
        ],
      },
  };
}

/// Everything but words is drawn alike on every host (fills, pills, borders,
/// where each element sits): at most 38 pixels of a section's image may
/// differ, so a lost element fails. Words are left out: macOS and Linux smooth
/// their edges too differently to compare by pixel, and their copy is tested
/// where they are written.
const _rest = 38;

/// The words the gallery draws, each a little past its box, where a glyph's
/// smoothed edge reaches. A field draws its words through an editable, not a
/// RichText.
List<Rect> _words(WidgetTester tester) => [
  for (final text in [
    ...find.byType(RichText).evaluate(),
    ...find.byType(EditableText).evaluate(),
  ])
    tester.getRect(find.byElementPredicate((e) => e == text)).inflate(2),
];

/// The [words] inside [section], in its image's coordinates.
List<Rect> _within(List<Rect> words, Rect section) => [
  for (final w in words)
    if (section.overlaps(w)) w.shift(-section.topLeft),
];

/// Why [actual] does not match [expected], or null when it does. A pixel
/// differs when a channel moves by more than a quarter; the image outside the
/// [words] may hold [_rest] such pixels.
Future<String?> galleryDifference(
  Uint8List actual,
  Uint8List expected,
  List<Rect> words,
) async {
  final (a, b) = (await _pixels(actual), await _pixels(expected));
  if (a.width != b.width || a.height != b.height) {
    return 'size ${a.width}x${a.height}, expected ${b.width}x${b.height}';
  }
  var n = 0;
  for (var y = 0; y < a.height; y++) {
    for (var x = 0; x < a.width; x++) {
      final at = Offset(x + .5, y + .5);
      if (words.any((w) => w.contains(at))) continue;
      final i = (y * a.width + x) * 4;
      for (var c = 0; c < 4; c++) {
        if ((a.bytes[i + c] - b.bytes[i + c]).abs() > 64) {
          n++;
          break;
        }
      }
    }
  }
  return n > _rest
      ? 'the image outside its words: $n pixels differ (limit $_rest)'
      : null;
}

Future<({int width, int height, Uint8List bytes})> _pixels(
  Uint8List png,
) async {
  final codec = await ui.instantiateImageCodec(png);
  final image = (await codec.getNextFrame()).image;
  final data = await image.toByteData();
  final pixels = (
    width: image.width,
    height: image.height,
    bytes: data!.buffer.asUint8List(),
  );
  image.dispose();
  codec.dispose();
  return pixels;
}

/// The account `account-remove` asks about: in a folder Harness made, or in one the person linked.
EngineAccount _removed(bool made) => EngineAccount(
  id: 'work',
  engine: AccountEngine.claude,
  isDefault: false,
  number: 2,
  name: 'Work',
  made: made,
);

class _Gallery extends StatelessWidget {
  const _Gallery({
    required this.browserApp,
    required this.deviceAppBands,
    required this.deviceAppRows,
    required this.deviceHistoryApp,
    required this.paneApp,
    required this.wideApp,
    required this.inboxApp,
    required this.paneMarks,
    required this.gapApp,
    required this.listApp,
    required this.listClock,
    required this.listBrowserApps,
    required this.connectorsApp,
    required this.connectors,
    required this.closeApp,
    required this.accountsApp,
    required this.signIns,
    required this.accountPicker,
    required this.usage,
  });

  /// Where Browser settings reads Faye's.
  final AppNotifier browserApp;

  /// The device app's offers its bands draw: offered, installing, failed.
  final List<DeviceAppOffer> deviceAppBands;

  /// The offers its Devices rows draw: offered, installing, failed, not opened, not running.
  final List<DeviceAppOffer> deviceAppRows;

  /// The account whose Device history has something to look at.
  final AppNotifier deviceHistoryApp;

  /// Four harnesses in the quad layout, whose pane area overflows its box
  /// both ways.
  final AppNotifier paneApp;

  /// 21 harnesses in Main left, past the 20 a layout arranges.
  final AppNotifier wideApp;

  /// The inbox's three needs and two results.
  final AppNotifier inboxApp;

  /// lead's message to api, its keys in web's pane and ops' rate limit,
  /// marking all four; Agent Messages' log reads its names.
  final AgentMessagesController paneMarks;
  final AppNotifier gapApp;

  /// A List tab: a row working and selected, one asking, one idle, one
  /// working since a time unknown, and a viewer whose owner is elsewhere.
  final AppNotifier listApp;

  /// The moment its rows' ages are read at.
  final MinuteClock listClock;

  /// List tabs whose selected agent has its Browser beside it: on a portrait
  /// screen, then a landscape one.
  final List<AppNotifier> listBrowserApps;

  /// The computer Settings ▸ Connectors reads, and its cards.
  final AppNotifier connectorsApp;
  final ConnectorsController connectors;

  /// This computer, where the closing agent runs.
  final AppNotifier closeApp;

  /// Two computers and the accounts of this one, in every state a row draws.
  final AppNotifier accountsApp;

  /// The sign-in panel's steps, with the account each names and its height. Their panels dispose them.
  final List<(AccountSignIn, String?, double)> signIns;

  /// New Harness with its Codex Account list open.
  final NewHarnessController accountPicker;

  /// Whether this computer shares usage, before sign-in.
  final ProductMeasurement usage;

  /// Each section's boundary is keyed this prefix and its id, the name of its images.
  static const sectionPrefix = 'elements/';
  static ValueKey<String> section(String id) => ValueKey('$sectionPrefix$id');

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    Widget title(String text) => Padding(
      padding: const EdgeInsets.only(top: 14, bottom: 8),
      child: Text(text, style: Theme.of(context).textTheme.labelLarge),
    );
    Widget gap() => const SizedBox(width: 16);
    // The pane header's title style (TerminalPanel).
    final headerTitle = workspaceBarTextStyle(
      color: terminalThemeFor(
        grid.AppTheme.palette.value,
        terminalThemeStore.value,
      ).foreground,
    );
    // Each section is its own image, with its own ground, so a pull request that changes one element changes only
    // its section's images.
    Widget section(String id, String text, List<Widget> children) =>
        RepaintBoundary(
          key: _Gallery.section(id),
          child: ColoredBox(
            color: Theme.of(context).colorScheme.surface,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 6),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [title(text), ...children],
              ),
            ),
          ),
        );
    return Material(
      color: Theme.of(context).colorScheme.surface,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          section(
            'about',
            'About box: TIM - Tmux IMproved, its rows from the shortcut table',
            [
              // On the app's own text style, as its route puts it, not the
              // gallery's Material, which hid #5654's underlines.
              DefaultTextStyle(
                style: DefaultTextStyle.of(context).style,
                child: const AboutTimBox(version: '1.4.77'),
              ),
            ],
          ),
          section('browser-setup', 'Set up Browser', [
            const SizedBox(
              width: 500,
              child: BrowserSetupPrompt(ownMachine: false),
            ),
          ]),
          section(
            'browser-settings',
            'Browser settings: a proxy with a saved password',
            [
              SizedBox(
                width: 420,
                height: 420,
                child: BrowserSettingsPage(
                  app: browserApp,
                  machineId: 'm',
                  agentId: 'faye',
                  onBack: () {},
                ),
              ),
            ],
          ),
          section(
            'browser-pane',
            'Browser in a terminal pane\'s header, plain, open and running; its tile off, starting, refused, running, failed with its fix on another computer and stopping',
            [
              Row(
                children: [
                  BrowserButton(open: false, onPressed: () {}),
                  gap(),
                  BrowserButton(open: true, onPressed: () {}),
                  gap(),
                  BrowserButton(open: false, running: true, onPressed: () {}),
                ],
              ),
              const SizedBox(height: 8),
              Wrap(
                spacing: 16,
                runSpacing: 8,
                children: [
                  for (final agent in [
                    'faye-off',
                    'faye-starting',
                    'faye-refused',
                    'faye-ready',
                    'faye-failed',
                    'faye-stopping',
                  ])
                    SizedBox(
                      key: ValueKey('gallery-browser-$agent'),
                      width: 340,
                      // Tall enough for the failed tile's whole fix, as a tile beside a terminal is.
                      height: 370,
                      // In the workspace, whose pane headers are compact.
                      child: BrowserPanel(
                        app: browserApp,
                        machineId: 'm',
                        agentId: agent,
                        // The failed one's fix is for another computer, which it names.
                        thisComputer: agent != 'faye-failed',
                        compactHeader: true,
                        onClose: () {},
                        newView: _Screen.new,
                      ),
                    ),
                ],
              ),
            ],
          ),
          section(
            'pane-model',
            'A pane header\'s model (#6271): Claude Code and Codex with their effort, a local model by its name, and a narrow header without the effort, then the family alone',
            [
              Wrap(
                spacing: 16,
                runSpacing: 8,
                children: [
                  for (final (text, shorter, width)
                      in <(String, List<String>, double)>[
                        ('Opus 5.6 · High', ['Opus 5.6', 'Opus'], 200),
                        ('GPT-6.2 Sol · High', ['GPT-6.2 Sol', 'GPT-6.2'], 200),
                        ('Qwen-35B', [], 200),
                        ('Opus 5.6 · High', ['Opus 5.6', 'Opus'], 90),
                        ('GPT-6.2 Sol · High', ['GPT-6.2 Sol', 'GPT-6.2'], 90),
                        ('Opus 5.6 · High', ['Opus 5.6', 'Opus'], 64),
                      ])
                    // As tall as a pane header.
                    SizedBox(
                      width: width,
                      height: 38,
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: PaneHeaderTextButton(
                          text: text,
                          shorter: shorter,
                          label: 'Model: $text',
                          onPressed: () {},
                        ),
                      ),
                    ),
                ],
              ),
            ],
          ),
          section(
            'desk-sync',
            'The workspace\'s line when the desk refuses a tab change',
            [
              // Without its shadow: a test draws one as a thick black frame,
              // which no snackbar has, and a real one is not drawn alike on
              // every host.
              Theme(
                data: Theme.of(context).copyWith(
                  snackBarTheme: Theme.of(context).snackBarTheme
                      .copyWith(elevation: 0),
                ),
                child: SizedBox(
                  width: 560,
                  child: deskSyncSnackBar.withAnimation(
                    kAlwaysCompleteAnimation,
                  ),
                ),
              ),
            ],
          ),
          section(
            'device-app',
            'The device app: its band offered, installing and failed; its Devices row offered, installing, failed, not opened and not running; on Windows and Linux, its band and row offered',
            [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 8,
                children: [
                  for (final offer in deviceAppBands)
                    SizedBox(
                      width: 720,
                      // No room for traffic lights, so the image is the same on every host.
                      child: DeviceAppBand(
                        offer: offer,
                        leadingClearance: 0,
                        platform: TargetPlatform.macOS,
                      ),
                    ),
                  for (final offer in deviceAppRows)
                    SizedBox(
                      width: 420,
                      child: DeviceAppRow(
                        offer: offer,
                        platform: TargetPlatform.macOS,
                      ),
                    ),
                  // Offered, in the tray app's words Windows and Linux share.
                  SizedBox(
                    width: 720,
                    child: DeviceAppBand(
                      offer: deviceAppBands.first,
                      leadingClearance: 0,
                      platform: TargetPlatform.linux,
                    ),
                  ),
                  SizedBox(
                    width: 420,
                    child: DeviceAppRow(
                      offer: deviceAppRows.first,
                      platform: TargetPlatform.linux,
                    ),
                  ),
                ],
              ),
            ],
          ),
          section(
            'device-history',
            'Device history: removed by a new device, left before anyone looked, both, and a plain row',
            [AccountDeviceHistory(app: deviceHistoryApp)],
          ),
          section(
            'device-conflict',
            'Machines, another key holds this computer\'s id: added after this computer joined, and before',
            [
              Column(
                children: [
                  for (final afterJoin in [true, false])
                    SizedBox(
                      width: 720,
                      child: DeviceConflictLine(
                        conflict: DeviceConflict(
                          pub: 'holder',
                          label: 'Old install',
                          fingerprint: 'E2FB·0DF5·5FD8·E6C7',
                          addedAt: DateTime(2026),
                          afterJoin: afterJoin,
                        ),
                      ),
                    ),
                ],
              ),
            ],
          ),
          section(
            'device-max',
            'Device cards: a Harness Max\'s drawn bar, a Pro\'s and a round dial\'s photographs',
            [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 16,
                children: [
                  for (final (model, status) in [
                    (
                      HarnessDeviceModel.max,
                      const DialStatus(attached: true, id: 'max', board: 'max'),
                    ),
                    (
                      HarnessDeviceModel.pro,
                      const DialStatus(
                        attached: true,
                        id: 'pro',
                        hw: 'harness-pro',
                        board: 'pro',
                      ),
                    ),
                    (
                      HarnessDeviceModel.harness,
                      const DialStatus(attached: true, id: 'round'),
                    ),
                  ])
                    SizedBox(
                      width: 200,
                      child: DeviceCard(
                        device: HarnessDevice(
                          key: model.name,
                          name: model.label,
                          model: model,
                          status: status,
                        ),
                        selected: model == HarnessDeviceModel.max,
                        onPressed: () {},
                      ),
                    ),
                ],
              ),
            ],
          ),
          section(
            'harness-eye',
            'The Harness Eye: its card selected, and its page with State and '
                'Activity, newest first',
            [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 16,
                children: [
                  SizedBox(
                    width: 200,
                    child: EyeCard(
                      machineName: 'Mac Studio',
                      selected: true,
                      onPressed: () {},
                    ),
                  ),
                  Expanded(
                    child: EyePage(
                      eye: HarnessEye(
                        id: 'eye',
                        plugged: true,
                        on: true,
                        lens: EyeLens.unknown,
                        aimed: true,
                        activity: [
                          for (final (i, kind, secs, outcome) in [
                            (0, EyeKind.look, null, 'fail-dark'),
                            (1, EyeKind.listen, 5, 'sent'),
                            (2, EyeKind.look, null, 'sent'),
                          ])
                            EyeActivity(
                              at: DateTime.utc(2026, 12, 14, 9, 30, i * 40),
                              agent: 'Builder0${i + 7}',
                              lab: i == 1 ? 'OpenAI' : 'Anthropic',
                              kind: kind,
                              secs: secs,
                              outcome: outcome,
                            ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
          section(
            'pane-area',
            'The pane area\'s scrollbars, while four panes overflow it both '
                'ways; Main left past 20 panes, scrolled part way: the main '
                'pane still, no dividers, drawn at half size',
            [
              SizedBox(
                width: 400,
                height: 300,
                child: PaneGrid(notifier: paneApp, swarmMode: true),
              ),
              const SizedBox(height: 16),
              SizedBox(
                width: 720,
                height: 320,
                child: FittedBox(
                  child: SizedBox(
                    key: const ValueKey('gallery-pane-wide'),
                    width: 1440,
                    height: 640,
                    child: PaneGrid(notifier: wideApp, swarmMode: true),
                  ),
                ),
              ),
            ],
          ),
          section(
            'pane-list',
            'List: its column, a row working and selected (Claude), asking, '
                'idle, working since a time unknown, in Background, and a '
                'viewer; the Layout '
                'palette with List last and the cursor on it; List current; '
                'the palette past 20 panes, Main left then List; an agent and its Browser on a portrait screen (narrow), then '
                'on a landscape one (70%), drawn at half size',
            [
              SizedBox(
                width: kPaneListWidth,
                height: 326,
                child: PaneListColumn(app: listApp, clock: listClock),
              ),
              const SizedBox(height: 16),
              // The palette's strip as it lays out five panes' cards, four over
              // three.
              SizedBox(
                width: 4 * 108 + 3 * 10,
                child: Wrap(
                  spacing: 10,
                  runSpacing: 10,
                  children: [
                    for (final (i, preset) in PanePreset.paletteFor(5).indexed)
                      SizedBox(
                        width: 108,
                        child: LayoutChoiceCard(
                          preset: preset,
                          count: 5,
                          index: i + 1,
                          selected: i == 0,
                          cursor: preset == PanePreset.list,
                          onTap: () {},
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 10),
              SizedBox(
                width: 108,
                child: LayoutChoiceCard(
                  preset: PanePreset.list,
                  count: 5,
                  index: PanePreset.paletteFor(5).length,
                  selected: true,
                  cursor: false,
                  onTap: () {},
                ),
              ),
              const SizedBox(height: 10),
              // Past 20 panes the palette offers two shapes.
              Row(
                children: [
                  for (final (i, preset) in PanePreset.paletteFor(21).indexed)
                    Padding(
                      padding: const EdgeInsets.only(right: 10),
                      child: SizedBox(
                        width: 108,
                        child: LayoutChoiceCard(
                          preset: preset,
                          count: 21,
                          index: i + 1,
                          selected: i == 0,
                          cursor: false,
                          onTap: () {},
                        ),
                      ),
                    ),
                ],
              ),
              // Wide enough for the agent's minimum beside a Browser at 70%,
              // and tall enough that a landscape screen's shape passes 70%:
              // drawn at half size to fit the page.
              for (final app in listBrowserApps) ...[
                const SizedBox(height: 16),
                SizedBox(
                  width: 700,
                  height: 320,
                  child: FittedBox(
                    child: SizedBox(
                      width: 1400,
                      height: 640,
                      child: PaneGrid(notifier: app, swarmMode: true),
                    ),
                  ),
                ),
              ],
            ],
          ),
          section(
            'pane-marks',
            'Pane marks: a message out, a message in, a harness\'s keys, '
                'the rate limit',
            [
              for (final agent in ['lead', 'api', 'web', 'ops'])
                SizedBox(
                  width: 300,
                  height: 28,
                  // A pane header's title, then its mark.
                  child: Row(
                    children: [
                      Text(agent, style: headerTitle),
                      PaneMessageMarkView(
                        controller: paneMarks,
                        machineId: 'm',
                        agentId: agent,
                        style: headerTitle,
                      ),
                    ],
                  ),
                ),
            ],
          ),
          section(
            'keys-not-sent',
            'Keys typed while another computer\'s link was down: the pane '
                'says Not sent; its composer keeps the message the link took, '
                'marked Not sent',
            [
              SizedBox(
                width: 700,
                height: 220,
                child: PaneGrid(notifier: gapApp, swarmMode: true),
              ),
            ],
          ),
          section(
            'share',
            'Share: Permission Can view, then Can control with what it hands '
                'over; People with a Can control row, its History open, and a '
                'removed row',
            [
              for (final (id, height) in [
                ('view', 580.0),
                ('control', 610.0),
                ('people', 700.0),
              ])
                SizedBox(
                  key: ValueKey('gallery-share-$id'),
                  width: 520,
                  height: height,
                  child: ShareHarnessDialog(
                    name: 'Climate dashboard',
                    engine: 'Claude Code',
                    manage: _shareAnswer,
                  ),
                ),
            ],
          ),
          section(
            'agent-messages',
            'Agent Messages: a message delivered, one queued with its file, and one from another tab',
            [
              AgentMessagesView(
                controller: paneMarks,
                tabId: 'tab',
                tabName: 'web',
                load: () async =>
                    (reached: true, complete: true, messages: _agentMessages),
                onClose: () {},
                onOpen: (_) {},
              ),
            ],
          ),
          section(
            'notification-inbox',
            'Notifications: a long name and question, a dialog, an account at '
                'its limit and two unread, and Mark read before the ×',
            [
              NotificationInbox(
                app: inboxApp,
                onOpen: (_) async => false,
                onClose: () {},
              ),
            ],
          ),
          section(
            'copied-chip',
            'Copied, by the pointer after a selection, by the text cursor '
                'after a program copies',
            [
              // Without the shadow it shares with tooltips: a test draws one
              // as a black frame.
              Theme(
                data: Theme.of(context).copyWith(
                  tooltipTheme: Theme.of(context).tooltipTheme.copyWith(
                    decoration:
                        (Theme.of(context).tooltipTheme.decoration!
                                as BoxDecoration)
                            .copyWith(boxShadow: const []),
                  ),
                ),
                child: const CopiedChip(),
              ),
            ],
          ),
          section(
            'share-button',
            'Share in the bottom bar: not shared, shared with 2 people, a '
                'public link',
            [
              ColoredBox(
                color: grid.AppPalette.swarmField,
                child: Material(
                  type: MaterialType.transparency,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      for (final share in const [
                        null,
                        HarnessShare(HarnessShareAccess.private, people: 2),
                        HarnessShare(HarnessShareAccess.public),
                      ]) ...[
                        gap(),
                        WorkspaceShareButton(
                          label: 'Share',
                          tooltip: 'Share',
                          share: share,
                          onPressed: () {},
                        ),
                      ],
                      gap(),
                    ],
                  ),
                ),
              ),
            ],
          ),
          section(
            'connections-card',
            'Connections cards: signed in; Reconnect to sign in again; a '
                'custom server, which has no button, with its Reconnect badge',
            [
              SizedBox(
                width: 720,
                height: 600,
                child: ConnectorsSection(
                  notifier: connectorsApp,
                  controller: connectors,
                ),
              ),
            ],
          ),
          section(
            'clone-pane',
            'Clone pane: receiving, with Cancel; waiting its turn; failed, '
                'with Choose folder and Retry',
            [
              // Two to a row: a tile is at least this wide on a desk.
              Wrap(
                spacing: 16,
                runSpacing: 16,
                children: [
                  for (final view in [
                    ClonePaneView(
                      repository: 'owner/big-repo',
                      engineLabel: 'Codex',
                      progress: const CloneProgress(
                        phase: ClonePhase.receiving,
                        revision: 4,
                        percent: 48,
                        bytes: 1300000000,
                        secondsLeft: 120,
                      ),
                      onCancel: () {},
                    ),
                    ClonePaneView(
                      repository: 'owner/big-repo',
                      engineLabel: 'Codex',
                      progress: const CloneProgress(
                        phase: ClonePhase.waiting,
                        revision: 1,
                        ahead: 2,
                      ),
                      onCancel: () {},
                    ),
                    ClonePaneView(
                      repository: 'owner/big-repo',
                      engineLabel: 'Codex',
                      failure: 'No access to owner/big-repo on Studio.',
                      onRetry: () {},
                      onChooseFolder: () {},
                    ),
                  ])
                    SizedBox(
                      width: 350,
                      height: 150,
                      child: ColoredBox(
                        color: grid.AppPalette.windowBg,
                        child: view,
                      ),
                    ),
                ],
              ),
            ],
          ),
          section(
            'close-children',
            'Close an agent that started harnesses: counted here and on one '
                'other computer, another that did not answer',
            [
              SizedBox(
                width: 560,
                height: 300,
                child: CloseChildrenPrompt(
                  app: closeApp,
                  parents: [
                    ('m', Agent(id: 'b8', name: 'Builder08', engine: 'claude')),
                  ],
                  answers: const {
                    'm': ChildrenAnswer(
                      here: 2,
                      away: [
                        ChildrenComputer(
                          machineId: 'm2',
                          name: 'Mac Studio',
                          count: 1,
                        ),
                      ],
                      notAsked: [
                        ChildrenComputer(machineId: 'm3', name: 'Linux box'),
                      ],
                    ),
                  },
                ),
              ),
            ],
          ),
          section(
            'accounts',
            'Accounts: Switch accounts automatically, on, with agents left to '
                'move; System default in use, one with its usage, one signed '
                'out, one read with nothing said and paused, one at its limit, one that is System default\'s too, and '
                'one signed in on another computer only; an old figure; a Codex one its Mac '
                'couldn\'t check, in its Mac\'s words; the sign-in panel\'s '
                'steps; Remove held by an agent that can\'t go to System default now, '
                'and what a removal left in its folder; '
                'the status bar\'s subscriptions, each account\'s percent with the MacBook Pro\'s too, '
                'one person\'s two accounts as one, and the tooltips of one also on the MacBook Pro and '
                'of one there alone; the menu a click opens, with one signed out here but in on the '
                'MacBook Pro; the account of the focused pane in its '
                'context, at its limit, and narrow',
            [
              ListenableBuilder(
                listenable: accountsApp.accounts,
                builder: (context, _) => accountsApp.accounts.here.isEmpty
                    ? const SizedBox()
                    : _AccountsElements(
                        app: accountsApp,
                        signIns: signIns,
                        foreground: headerTitle.color!,
                      ),
              ),
            ],
          ),
          section(
            'account-remove',
            'Remove an account: the confirm, in red; then a folder the person '
                'linked; then a folder Remove couldn\'t delete',
            [
              for (final made in const [true, false])
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: SizedBox(
                    width: 500,
                    height: 260,
                    child: AccountConfirm(
                      title: removeTitle(_removed(made)),
                      computer: 'Mac Studio',
                      line: removeLine(_removed(made)),
                      action: kRemove,
                      working: kRemoving,
                      danger: true,
                    ),
                  ),
                ),
              SizedBox(
                width: 500,
                height: 300,
                child: _RemoveRefused(
                  account: _removed(true),
                  answer: const {'error': 'FOLDER_NOT_REMOVED'},
                ),
              ),
            ],
          ),
          section(
            'footer',
            'The footer: every Claude account\'s percent of both computers and Codex\'s on the '
                'left, the focused pane\'s account before its computer on the '
                'right; then narrow',
            [
              ListenableBuilder(
                listenable: accountsApp.accounts,
                builder: (context, _) => Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 8,
                  children: [
                    if (accountsApp.accounts.here.isNotEmpty)
                      for (final width in const [720.0, 490.0])
                        _Footer(
                          app: accountsApp,
                          foreground: headerTitle.color!,
                          width: width,
                        ),
                  ],
                ),
              ),
            ],
          ),
          section(
            'models-accounts',
            'Models\' accounts: from a pane\'s chip, and alone, for new agents; '
                'New Harness\'s Codex Account list, one account signed out and one paused',
            [
              for (final pane in const [
                (machineId: 'm', agentId: 'builder'),
                null,
              ])
                _ModelsAccounts(app: accountsApp, pane: pane),
              // The form sits a little above the middle of what it is given: room for its list below leaves as much
              // empty above it, which is not drawn.
              ClipRect(
                child: Align(
                  alignment: Alignment.bottomCenter,
                  widthFactor: 1,
                  heightFactor: .75,
                  child: SizedBox(
                    width: 680,
                    height: 580,
                    child: DesktopChrome(
                      child: NewHarnessForm(
                        controller: accountPicker,
                        desktop: true,
                        embedded: true,
                        onClose: () {},
                        onCreated: () {},
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
          section(
            'account-note',
            'An agent\'s account under its pane\'s header: every state, also with only paused accounts left; then '
                '300 wide, and there at twice the text size',
            [
              for (final agent in _accountStates.keys)
                _accountNote(accountsApp, agent),
              for (final scale in const [1.0, 2.0])
                for (final agent in const [
                  'commands',
                  'sign-in',
                  'none',
                  'moved-in-doubt',
                ])
                  _accountNote(accountsApp, agent, width: 300, scale: scale),
            ],
          ),
          section(
            'message-line',
            'What became of a message, over the message box: it waits, three wait, it was refused; then left in the '
                'agent\'s prompt, also 320 wide',
            [
              for (final (line, width) in const [
                ((text: kWaitingToSend, error: false), 720.0),
                ((text: '3 messages waiting', error: false), 720.0),
                (
                  (
                    text:
                        'Claude Code is asking for permission. Answer it first, in the app or in its terminal, then '
                        'send the message again.',
                    error: true,
                  ),
                  720.0,
                ),
                (_leftInPrompt, 720.0),
                (_leftInPrompt, 320.0),
              ])
                SizedBox(width: width, child: SentMessageLine(line)),
            ],
          ),
          section(
            'usage-sharing',
            'Share product usage data: closed, then with what is shared open',
            [
              for (final state in const ['closed', 'open'])
                Padding(
                  key: ValueKey('gallery-usage-$state'),
                  padding: const EdgeInsets.only(bottom: 8),
                  child: SetupUsageChoice(measurement: usage),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

/// A message left in the agent's prompt (`messageWithheldText`, cli/src/lib/messageHolds.ts).
const _leftInPrompt = (
  text:
      'Not sent: Claude Code asked you a question first. Answer it, then press Enter in its terminal to send your '
      'message, or clear it there.',
  error: true,
);

/// What each agent's frame says of its account: a limit with a switch, with commands that end, with a sign-in first, with
/// no other account, also with Claude Code's own menu open ([_atMenu]), with every account at its limit, or the others
/// paused; a switch that waits, for the turn or for an open question ([_waitsAtMenu]), with commands its Now stops or
/// can't count, goes on, may not have gone on (one that went through says nothing, #5852), or was made by a Now, also with
/// a command that outlived it; and each reason for none.
const _atMenu = 'at-menu';
const _waitsAtMenu = 'waiting-at-menu';
final _accountStates = () {
  // Within a day, and the same words whenever it runs.
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day, 15, 45);
  final resetsAt =
      (today.isAfter(now)
              ? today
              : DateTime(now.year, now.month, now.day + 1, 15, 45))
          .millisecondsSinceEpoch;
  Map<String, Object?> state(
    String show, {
    String? why,
    String? stop = 'stop',
    String? to = 'work',
    int? commands,
  }) => {
    'show': show,
    'why': ?why,
    'stop': ?stop,
    'from': _ownAccount,
    'to': ?to,
    'resetsAt': resetsAt,
    'commands': ?commands,
  };
  return {
    'choice': state('choice'),
    'commands': state('choice', commands: 2),
    'sign-in': state('choice', why: 'signed_out', to: 'lab'),
    'alone': state('choice', to: null),
    _atMenu: state('choice', to: null),
    'none': state('none', to: 'full'),
    'none-paused': {...state('none', to: null), 'paused': true},
    'waiting': state('waiting', stop: null),
    _waitsAtMenu: state('waiting', stop: null),
    'waiting-commands': state('waiting', stop: null, commands: 2),
    'waiting-uncounted': {...state('waiting', stop: null), 'uncounted': true},
    'moving': state('moving'),
    'moved-now': {...state('moved'), 'stoppedTurn': true},
    'moved-now-survivors': {
      ...state('moved', commands: 2),
      'stoppedTurn': true,
      'survivors': 1,
    },
    'moved-in-doubt': state('moved', why: 'unsure'),
    for (final why in const [
      'draft',
      'other_copy',
      'two_panes',
      'busy',
      'asks',
      'disk',
      'went_back',
      'lab_refused',
      'no_room',
      'unsure',
      'history_apart',
      'not_ready',
      'paused',
      'home_unknown',
    ])
      why: state('refused', why: why),
    // Codex refused it there, and it is back where it was (#5900): a Codex agent, on Codex's own accounts.
    'refused-back': {
      ...state('refused', why: 'lab_refused'),
      'from': 'default',
      'back': true,
    },
    'refused-commands': state('refused', why: 'commands', commands: 1),
    'refused-at-no-limit': state(
      'refused',
      why: 'commands',
      stop: null,
      commands: 1,
    ),
  };
}();

Widget _accountNote(
  AppNotifier app,
  String agentId, {
  double width = 720,
  double scale = 1,
}) {
  final machine = app.stateOf('m')!;
  return Padding(
    padding: const EdgeInsets.only(bottom: 4),
    child: MediaQuery.withClampedTextScaling(
      minScaleFactor: scale,
      maxScaleFactor: scale,
      child: SizedBox(
        width: width,
        child: AccountNote(
          notifier: app,
          machine: machine,
          agent: machine.agents.firstWhere((each) => each.id == agentId),
          onResized: () {},
        ),
      ),
    ),
  );
}

/// The Models list as [pane]'s model chip opens it, or with none as Models does.
class _ModelsAccounts extends StatefulWidget {
  const _ModelsAccounts({required this.app, required this.pane});
  final AppNotifier app;
  final ({String machineId, String agentId})? pane;

  @override
  State<_ModelsAccounts> createState() => _ModelsAccountsState();
}

class _ModelsAccountsState extends State<_ModelsAccounts> {
  final _readings = ModelsMenuController();
  late final _catalog = ModelSearchCatalog(
    widget.app.modelManager,
    _readings,
    pollHosts: false,
  );
  late final _search = SwarmSearchController(
    widget.app,
    const [],
    models: _catalog,
    adding: true,
    activityFirst: true,
    modelsPane: widget.pane,
  )..setQuery(':');

  @override
  void initState() {
    super.initState();
    _catalog.setVisible(true);
  }

  @override
  void dispose() {
    _search.dispose();
    _catalog.dispose();
    _readings.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SizedBox(
    width: 680,
    height: 340,
    child: DesktopChrome(
      child: ListenableBuilder(
        listenable: _search,
        builder: (context, _) => SwarmSearchResults(
          search: _search,
          onChoose: (_) {},
          onRefocus: () {},
          showPreview: false,
        ),
      ),
    ),
  );
}

/// Settings ▸ Accounts, its sign-in panel and the status bar's way to them.
class _AccountsElements extends StatelessWidget {
  const _AccountsElements({
    required this.app,
    required this.signIns,
    required this.foreground,
  });

  final AppNotifier app;

  final List<(AccountSignIn, String?, double)> signIns;

  /// The status bar's ink.
  final Color foreground;

  /// What the status bar says of the subscriptions.
  WorkspaceSubscriptionUsage get _usage =>
      WorkspaceSubscriptionUsage.of(app.accounts, const [], DateTime.now());

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      SizedBox(width: 720, height: 1340, child: AccountsScreen(notifier: app)),
      // Use's question, Move all's with agents working and with none, and what a Move all came to (#5820).
      ExcludeFocus(
        child: Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final (title, lines, line, choices) in [
              (
                'Use Work on Mac Studio',
                ['61% used · resets in 3h 11m'],
                "11 agents are running on other accounts. Moving them keeps their conversations, but uses some of Work's quota.",
                [('New only', MoveWay.newOnly), ('Move all', MoveWay.whenIdle)],
              ),
              (
                'Move 6 agents to Work?',
                ['Mac Studio'],
                '2 are working. Background commands stop; each agent is told to start them again.',
                [('When idle', MoveWay.whenIdle), ('Now', MoveWay.now)],
              ),
            ])
              SizedBox(
                width: 420,
                height: 270,
                child: MoveAllPrompt(
                  title: title,
                  lines: lines,
                  line: line,
                  choices: choices,
                ),
              ),
            for (final moving in const [
              MoveAll(moveId: 'g', to: 'work', left: 7),
              MoveAll(
                moveId: 'g',
                to: 'work',
                moved: ['b1', 'b2'],
                stayed: [(agentId: 'b3', why: SwitchWhy.draft, from: null)],
              ),
            ])
              SizedBox(
                width: 300,
                child: MoveProgress(
                  moving: moving,
                  to: 'Work',
                  engine: const EngineAccounts(engine: AccountEngine.claude),
                  nameOf: (_) => 'Builder03',
                  onStop: () {},
                ),
              ),
          ],
        ),
      ),
      // Nothing here takes the focus: the page has one, and the Close warning's Cancel is drawn with it.
      ExcludeFocus(
        child: Wrap(
          children: [
            for (final (signIn, account, height) in signIns)
              SizedBox(
                width: 360,
                height: height,
                child: SignInPanel(
                  signIn: signIn,
                  machineName: 'Mac Studio',
                  accountName: account,
                ),
              ),
          ],
        ),
      ),
      const SizedBox(height: 16),
      const SizedBox(width: 560, height: 380, child: _RemoveRefused()),
      const SizedBox(height: 8),
      // What a removal left in the account's folder, under the engine's rows (computer_accounts.dart).
      Text(
        staysLine(1, _RemoveRefused._work),
        style: AppType.body(color: grid.AppPalette.textSecondary),
      ),
      const SizedBox(height: 16),
      ColoredBox(
        color: grid.AppTheme.palette.value.workspace,
        child: SizedBox(
          width: WorkspaceAccountsMenu.width,
          child: WorkspaceSubscriptionStrip(
            usage: _usage,
            foreground: foreground,
            surface: grid.AppTheme.palette.value.workspace,
            onOpen: (_, _) {},
          ),
        ),
      ),
      const SizedBox(height: 8),
      // Work's tooltip, one person's two accounts, also on the MacBook Pro; and +1's, Studio, there alone.
      Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (final each in [
            ..._usage.accounts.first.others.take(1),
            ..._usage.accounts.first.unshown.take(1),
          ])
            _HeldTooltip(each.tooltip),
        ],
      ),
      const SizedBox(height: 8),
      // A ribbon theme paints its words itself, not as text the gallery leaves out, so only the plain one is drawn.
      for (final (id, width) in [
        ('work', 480.0),
        ('full', 480.0),
        ('work', 260.0),
      ])
        ColoredBox(
          color: grid.AppTheme.palette.value.workspace,
          child: SizedBox(
            width: width,
            child: Align(
              alignment: Alignment.centerRight,
              child: _paneContext(app, foreground, id),
            ),
          ),
        ),
      const SizedBox(height: 8),
      // The menu's surface without its shadow, which a test draws as a black frame.
      Material(
        color: grid.AppMenu.fill,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(grid.AppMenu.panelRadius),
          side: BorderSide(color: grid.AppMenu.rim),
        ),
        child: SizedBox(
          width: WorkspaceAccountsMenu.width,
          child: WorkspaceAccountsMenu(
            accounts: app.accounts,
            subscriptions: app.modelsMenu,
            engine: 'claude',
            onManage: () {},
            onSignIn: (_) {},
            onRefused: (_) {},
          ),
        ),
      ),
    ],
  );
}

/// A tooltip held open, as it is drawn: without its shadow, which a test draws as a black frame.
class _HeldTooltip extends StatelessWidget {
  const _HeldTooltip(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context).tooltipTheme;
    return Container(
      padding: theme.padding,
      decoration: (theme.decoration! as BoxDecoration).copyWith(
        boxShadow: const [],
      ),
      child: Text(text, style: theme.textStyle),
    );
  }
}

/// Remove… as it stays open after a refusal (account_menu.dart `showRemoveAccount`): its line in red under the text,
/// each agent that holds it with a Switch, Cancel and Remove again. By default its agents couldn't all go to System
/// default.
class _RemoveRefused extends StatelessWidget {
  const _RemoveRefused({
    this.account = _work,
    this.answer = const {'error': 'AGENT_STAYS', 'agents': _held},
  });

  final EngineAccount account;
  final Map<String, dynamic> answer;

  static const List<Map<String, dynamic>> _held = [
    {'agentId': 'a1', 'why': 'busy'},
    {'agentId': 'a2', 'why': 'draft'},
  ];

  static String? _name(String id) =>
      const {'a1': 'Docs', 'a2': 'Fix the login'}[id];

  // Agents run on it: its Remove says their background commands stop.
  static const _work = EngineAccount(
    id: 'work',
    engine: AccountEngine.claude,
    isDefault: false,
    name: 'Work',
    agents: ['a1', 'a2'],
  );

  @override
  Widget build(BuildContext context) => DesktopPromptSurface(
    body: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(removeTitle(account), style: DesktopChrome.heading()),
        const SizedBox(height: 4),
        Text('Mac Studio', style: DesktopChrome.metadata()),
        const SizedBox(height: DesktopChrome.groupGap),
        Text(removeLine(account), style: DesktopChrome.text(size: 13)),
      ],
    ),
    footer: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        DesktopPromptMessage(
          removeError(answer, account, 'Mac Studio'),
          color: Theme.of(context).colorScheme.error,
        ),
        for (final each in [...?answer['agents'] as List?])
          Padding(
            padding: const EdgeInsets.only(top: DesktopChrome.controlGap),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    heldLine(
                      each,
                      account,
                      _name,
                      now: DateTime(2026, 12, 22),
                      h24: true,
                    ),
                    style: DesktopChrome.text(size: 13),
                  ),
                ),
                TextButton(onPressed: () {}, child: const Text(kSwitch)),
              ],
            ),
          ),
      ],
    ),
    actions: [
      TextButton(onPressed: () {}, child: const Text('Cancel')),
      FilledButton(
        onPressed: () {},
        style: grid.dangerButtonStyle(),
        child: const Text(kRemove),
      ),
    ],
  );
}

/// The footer as a person sees it, [width] wide: the subscriptions on the left, the focused pane's context on the right.
class _Footer extends StatelessWidget {
  const _Footer({
    required this.app,
    required this.foreground,
    required this.width,
  });

  final AppNotifier app;

  /// The status bar's ink.
  final Color foreground;

  final double width;

  @override
  Widget build(BuildContext context) {
    final cell = workspaceBarCellSizeOf(context);
    final surface = grid.AppTheme.palette.value.workspace;
    final usage = WorkspaceSubscriptionUsage.of(
      app.accounts,
      const [],
      DateTime.now(),
    );
    // As the bar gives it: room for every figure, or, narrow, for each engine's first.
    double room(String Function(WorkspaceSubscriptionAccount) text) =>
        usage.accounts.fold(
          0.0,
          (width, account) =>
              width +
              cell.width * 3 +
              MediaQuery.textScalerOf(context).scale(14) +
              workspaceBarTextSizeOf(context, text(account)).width,
        );
    final usageWidth = room((account) => account.figures);
    final narrowWidth = room((account) => account.figure);
    return ColoredBox(
      color: surface,
      child: SizedBox(
        width: width,
        height: workspaceBarControlHeight(context),
        child: Padding(
          padding: EdgeInsets.symmetric(horizontal: cell.width),
          child: Row(
            children: [
              SizedBox(
                width: width < usageWidth * 2 ? narrowWidth : usageWidth,
                child: WorkspaceSubscriptionStrip(
                  usage: usage,
                  foreground: foreground,
                  surface: surface,
                  onOpen: (_, _) {},
                ),
              ),
              SizedBox(width: cell.width * 2),
              Expanded(
                child: Align(
                  alignment: Alignment.centerRight,
                  child: _paneContext(app, foreground, 'work'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The footer's context of a pane on [id], Mac Studio's.
Widget _paneContext(AppNotifier app, Color foreground, String id) {
  final account = app.accounts.here.first.accounts.firstWhere(
    (each) => each.id == id,
  );
  final shown = PaneAccount(
    engine: AccountEngine.claude,
    opens: true,
    usage: WorkspaceSubscriptionAccount.of(
      account,
      id: id,
      name: accountName(account),
      about: [AccountEngine.claude.label],
      usageOf: app.accounts.usageOf,
      now: DateTime.now(),
    ),
  );
  return WorkspaceStatusLine(
    parts: statusLineParts(
      provider: '',
      machine: 'Mac Studio',
      project: 'openharness',
      branch: 'main',
      separateMachine: true,
      account: shown.line(foreground, grid.AppTheme.palette.value.workspace),
    ),
    links: {
      StatusLineField.account: (
        label: shown.label,
        tooltip: shown.tooltip,
        onPressed: () {},
      ),
    },
    color: true,
  );
}

/// This computer, Mac Studio, and a MacBook Pro. No account is read yet.
AppNotifier _accountsApp() {
  final app = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
    connectionForTest: _AccountsDaemon.new,
    experimentalSettingsTransport: const _SwitchAccountsOn(),
  );
  for (final (id, name) in [('m', 'Mac Studio'), ('m2', 'MacBook Pro')]) {
    final machine = Machine(
      machineId: id,
      name: name,
      authMode: MachineAuthMode.remote,
      status: 'online',
    );
    app.machines.add(machine);
    app.machineStates[id] = MachineState(machine)
      ..nodeOnline = true
      ..localOnly = id == 'm'
      ..connectionStatus = ConnectionStatus.connected;
  }
  return app
    ..currentUser = const CurrentUserProfile(
      id: 'u1',
      email: 'ada@example.invalid',
    )
    ..openAccounts = (_, {signInTo}) {}
    ..openAgentPicker = (_, _) {};
}

/// An account that has `Switch accounts automatically` on.
class _SwitchAccountsOn implements ExperimentalSettingsTransport {
  const _SwitchAccountsOn();

  @override
  Future<Map<String, dynamic>> read() async => {
    'accountId': 'u1',
    'revision': 1,
    'features': {'switch_accounts': true},
  };

  @override
  Future<Map<String, dynamic>> write(
    String accountId,
    ExperimentalFeature feature,
    bool enabled,
  ) => read();
}

/// The gallery's Codex agents: the rest are Claude Code's.
const _codexAgents = {'refused-back'};

/// This computer's System default for Claude Code, by the id an agent with no folder of its own has too.
final _ownAccount = accountId('claude', 'default');

/// A computer as its accounts service answers: made-up people, nobody's login.
class _AccountsDaemon extends WsConn {
  _AccountsDaemon(String id)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => {
    if (payload.containsKey('agentId')) 'account': _ownAccount,
    // Codex has room, for the one agent with no account of its own left.
    if (type == 'accounts_choices')
      'choices': [
        {
          'agentId': 'none',
          'state': {'stop': 'stop'},
          'codex': true,
        },
        // Its Codex account that refused the conversation, by the name its computer gives it.
        {
          'agentId': 'refused-back',
          'state': {'stop': 'stop'},
          'to': 'Work',
        },
      ],
    'engines': [
      if (type.startsWith('accounts_') && machineId == 'm') ...[
        {
          'engine': 'claude',
          'newAgents': _ownAccount,
          'sameAsDefault': 'same',
          'left': 2,
          // Move all to Work, under way (#5820).
          'moving': {
            'moveId': 'g',
            'to': 'work',
            'left': 2,
            'moved': ['b3'],
            'stayed': <Object?>[],
          },
          'accounts': [
            _account(_ownAccount, name: 'Personal', email: 'ada', used: 4),
            _account('work', number: 1, name: 'Work', email: 'grace', used: 61),
            _account('lab', number: 2, name: 'Lab', state: 'out'),
            _account(
              'spare',
              number: 6,
              name: 'Spare',
              email: 'grace',
              unavailable: true,
              paused: true,
            ),
            _account(
              'full',
              number: 3,
              email: 'alan',
              used: 100,
              limited: true,
            ),
            _account('same', number: 4, email: 'ada', sameAs: _ownAccount),
          ],
          'notHere': [
            {
              'key': 'studio',
              'number': 5,
              'name': 'Studio',
              'computers': ['m2'],
            },
          ],
        },
        {
          'engine': 'codex',
          'newAgents': 'default',
          'accounts': [
            _account(
              'default',
              email: 'ada',
              used: 84,
              read: const Duration(hours: 2, minutes: 10),
            ),
            // A status run its Mac ended (#6006).
            _account(
              'stuck',
              number: 1,
              state: 'unknown',
              unknownLine: 'Codex may be waiting for keychain access. Allow it, then refresh.',
            ),
          ],
        },
      ],
      // The MacBook Pro: Work, read there an hour before, as its System default; Lab, signed out here; and Studio, signed
      // in there alone.
      if (type.startsWith('accounts_') && machineId == 'm2')
        {
          'engine': 'claude',
          'newAgents': 'w2',
          'accounts': [
            _account(
              'w2',
              key: 'work-grace',
              email: 'grace',
              used: 58,
              read: const Duration(hours: 1),
            ),
            _account(
              'lab2',
              key: 'lab-',
              number: 2,
              name: 'Lab',
              email: 'lin',
              used: 23,
            ),
            _account(
              'studio',
              key: 'studio',
              number: 5,
              name: 'Studio',
              email: 'joan',
              used: 37,
            ),
          ],
        },
    ],
  };

  static Map<String, dynamic> _account(
    String id, {
    String? key,
    int? number,
    String? name,
    String? email,
    String state = 'in',
    double? used,
    bool limited = false,
    String? sameAs,
    Duration read = Duration.zero,
    bool unavailable = false,
    bool paused = false,
    String? unknownLine,
  }) {
    final now = DateTime.now();
    // Not a whole minute ahead, nor [read] a whole hour ago, so that a slow run reads the same.
    final resets = now
        .add(const Duration(hours: 3, minutes: 11, seconds: 50))
        .millisecondsSinceEpoch;
    return {
      'id': id,
      'key': key ?? '$id-${email ?? ''}',
      'number': number,
      'name': name,
      'email': email == null ? null : '$email@example.invalid',
      'organization': email == null ? null : 'Example Org',
      'plan': email == null ? null : 'max',
      'state': state,
      'inUse': id == 'default' || id == _ownAccount,
      'limitedUntil': limited ? resets : null,
      'sameAs': sameAs,
      if (unavailable) 'usageUnavailable': true,
      if (paused) 'paused': true,
      'unknownLine': ?unknownLine,
      'usage': [
        if (used != null)
          {
            'window': 'seven_day',
            'usedPercent': used,
            'resetsAt': resets,
            'at': now.subtract(read).millisecondsSinceEpoch,
          },
      ],
    };
  }
}

/// A computer with two Codex accounts, each in its folder.
class _CodexAccountsDaemon extends WsConn {
  _CodexAccountsDaemon()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  static const _folders = [
    {'id': 'work', 'path': '/accounts/work', 'label': 'Work'},
    {'id': 'personal', 'path': '/accounts/personal', 'label': 'Personal'},
    {'id': 'lab', 'path': '/accounts/lab', 'label': 'Lab'},
  ];

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => switch (type) {
    // Lab is signed out: there, greyed, with why. Personal is paused: picked as any other, and says so.
    'accounts_list' => {
      'engines': [
        {
          'engine': 'codex',
          'accounts': [
            {'id': 'codex-default', 'state': 'in', 'inUse': true},
            for (final row in _folders)
              {
                'id': row['id'],
                'name': row['label'],
                'state': row['id'] == 'lab' ? 'out' : 'in',
                if (row['id'] == 'personal') 'paused': true,
              },
          ],
          'newAgents': 'codex-default',
        },
      ],
    },
    'codex_profiles_list' => {'profiles': _folders},
    'engines_probe' => {
      'engines': [
        {'engine': 'codex', 'installed': true, 'supportsCodexHome': true},
      ],
    },
    _ => const {},
  };
}

/// A sign-in at each step of its panel, with the account it signs in to again: the page opening, its redirect waited
/// for, a code to paste, a code to enter, finishing, and failed; and how tall each is drawn, two to a row.
List<(AccountSignIn, String?, double)> _signIns() {
  const claude = {
    'state': 'page',
    'url':
        'https://claude.com/cai/oauth/authorize?client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e'
        '&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fcallback&state=made-up',
    'codeUrl': 'https://claude.ai/oauth/authorize?z-made-up_page_that_ends_on_a_code-0123456789',
  };
  AccountSignIn signIn(
    Map<String, dynamic> answer, {
    String engine = 'claude',
    bool portTaken = false,
  }) => AccountSignIn(
    engine: engine,
    accountId: 'account',
    here: false,
    ask: (payload) async => payload['device'] == true
        ? const {
            'state': 'page',
            'url': 'https://auth.openai.com/codex/device',
            'userCode': 'ABCD-12345',
          }
        : answer,
    open: (_) async => true,
    listen: (_) async => portTaken ? null : _Port(),
  );
  return [
    (signIn(const {'state': 'starting'}), null, 300),
    (signIn(claude), null, 300),
    (signIn(claude, portTaken: true), null, 390),
    (
      signIn(
        const {
          'state': 'page',
          'url':
              'https://auth.openai.com/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann'
              '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=made-up',
        },
        engine: 'codex',
        portTaken: true,
      ),
      null,
      390,
    ),
    (signIn(const {'state': 'checking'}), null, 250),
    (signIn(const {'error': 'ENGINE_UNAVAILABLE'}), 'Work', 250),
  ];
}

/// A port no redirect comes to.
class _Port implements RedirectCatcher {
  @override
  Future<String> get caught => Completer<String>().future;

  @override
  Future<void> close() async {}
}

/// lead's review, delivered to api, then its build for qa, queued with the
/// file it carries, then pm in tab app asking builder here, marked
/// `from app`. Days past, so each row's time reads the same on any day.
final _agentMessages = [
  for (final (id, from, to, text, state, file, otherTabs) in [
    ('m1', 'lead', 'api', 'Review of 3f2a9c1', 'delivered', null, null),
    (
      'm2',
      'lead',
      'qa',
      'The build',
      'queued',
      const AgentMessageFile(name: 'build.zip', size: 19293798),
      null,
    ),
    (
      'm3',
      'pm',
      'builder',
      'Ship the login fix',
      'delivered',
      null,
      (to: false, tabIds: const ['app']),
    ),
  ])
    AgentMessage(
      id: id,
      tabId: 'tab',
      from: AgentMessageParty(machineId: 'm', agentId: from, name: from),
      to: [AgentMessageParty(machineId: 'm', agentId: to, name: to)],
      text: text,
      at: DateTime(2026, 10, 9, 14, 2),
      statuses: [
        AgentMessageStatus(
          machineId: 'm',
          agentId: to,
          state: AgentMessageState.parse(state)!,
          at: DateTime(2026, 10, 9, 14, 2).millisecondsSinceEpoch,
        ),
      ],
      file: file,
      otherTabs: otherTabs,
    ),
];

/// Faye's computer as Browser settings and her Browser panels ask it: a SOCKS5 proxy whose password it keeps.
/// Three cards as a computer lists them, with nothing asked of it.
class _ConnectorCards extends ConnectorsController {
  _ConnectorCards(super.app) {
    cards = const [
      ConnectorCard(
        code: 'linear',
        name: 'Linear',
        description: 'Issues, projects and cycles.',
        state: 'connected',
        account: 'ana@example.com',
        tools: true,
      ),
      ConnectorCard(
        code: 'notion',
        name: 'Notion',
        description: 'Pages and databases.',
        state: 'reconnect',
        tools: true,
      ),
      ConnectorCard(
        code: 'team-wiki',
        name: 'Team wiki',
        description: 'A server this computer added.',
        state: 'reconnect',
        auth: 'custom',
        custom: true,
        tools: true,
      ),
    ];
  }

  @override
  Future<void> refresh({bool sync = false}) async {}
}

class _BrowserSettingsApp extends AppNotifier {
  _BrowserSettingsApp()
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
      ) {
    // Her computer, with one agent's browser off, two she starts (one whose agent isn't running), one's running, one's
    // whose Podman machine has too little memory, with its fix, and one's she is stopping.
    const machine = Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      name: 'Ken Mac',
    );
    machines = [machine];
    machineStates['m'] = MachineState(machine)
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..agents = const [
        Agent(id: 'faye-off', name: 'Faye', engine: 'claude'),
        Agent(id: 'faye-starting', name: 'Faye', engine: 'claude'),
        Agent(id: 'faye-refused', name: 'Faye', engine: 'claude'),
        Agent(
          id: 'faye-ready',
          name: 'Faye',
          engine: 'claude',
          browser: AgentBrowser(state: 'ready'),
        ),
        Agent(
          id: 'faye-failed',
          name: 'Faye',
          engine: 'claude',
          browser: AgentBrowser(
            state: 'failed',
            error: 'podman_memory',
            machine: 'podman-machine-default',
            platform: 'darwin',
          ),
        ),
        Agent(
          id: 'faye-stopping',
          name: 'Faye',
          engine: 'claude',
          browser: AgentBrowser(state: 'ready'),
        ),
      ];
  }

  /// A Start her computer has not yet answered, and one it refuses: that agent isn't running.
  @override
  Future<void> agentBrowserStart(String machineId, String agentId) =>
      agentId == 'faye-refused'
      ? Future.error(
          const WsRequestFailure(
            responseType: 'agent_browser_start_result',
            code: 'NOT_RUNNING',
          ),
        )
      : Completer<void>().future;

  /// A Stop her computer has taken and not yet finished: the browser is still on.
  @override
  Future<void> agentBrowserStop(String machineId, String agentId) =>
      Completer<void>().future;

  /// The running browser's stream, opened as soon as it is asked for.
  @override
  BrowserStream browserStream(String machineId, String agentId) {
    late final BrowserStream stream;
    stream = BrowserStream(
      machineId: machineId,
      agentId: agentId,
      send: (type, payload) async {
        if (type == 'agent_browser_open') {
          scheduleMicrotask(
            () => stream.handleFrame('agent_browser_open_result', {
              'requestId': payload['requestId'],
              'streamId': '0f8fad5b-d9cb-469f-a165-70867728950e',
            }),
          );
        }
        return true;
      },
      sendBinary: (_) async => true,
    );
    return stream;
  }

  @override
  Future<BrowserSettings> agentBrowserSettings(
    String machineId,
    String agentId,
  ) async => const BrowserSettings(
    proxy: BrowserProxy(
      scheme: 'socks5',
      host: 'proxy.example',
      port: 1080,
      username: 'faye',
      passwordSet: true,
    ),
    languages: 'vi-VN, en-US',
  );
}

/// A running browser's screen, as its page would draw a site: a page under an address bar.
class _Screen extends FakeBrowserView {
  _Screen() : super(ready: true);

  @override
  Widget build(BuildContext context) => const ColoredBox(
    key: ValueKey('browser-screen'),
    color: Color(0xFFFFFFFF),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ColoredBox(color: Color(0xFFDEE1E6), child: SizedBox(height: 28)),
      ],
    ),
  );
}

/// Matches when [galleryDifference] finds none. A mismatch fails with what
/// differs and saves the image it drew to the system temp folder, never into
/// the source tree, where CI's runner would count it as a changed source.
class _NearlyComparator extends LocalFileComparator {
  _NearlyComparator(super.testFile);

  /// The words of the image being compared.
  List<Rect> words = const [];

  @override
  Future<bool> compare(Uint8List imageBytes, Uri golden) async {
    final file = File.fromUri(basedir.resolveUri(golden));
    final problem = file.existsSync()
        ? await galleryDifference(imageBytes, file.readAsBytesSync(), words)
        : 'no image yet; make it with --update-goldens';
    if (problem == null) return true;
    final drawn = File(
      '${Directory.systemTemp.createTempSync('elements-gallery-').path}/'
      '${golden.pathSegments.last}',
    )..writeAsBytesSync(imageBytes);
    throw FlutterError('$golden: $problem. What it drew: ${drawn.path}');
  }
}
