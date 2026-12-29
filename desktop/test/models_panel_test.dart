import 'support/workspace_tools.dart';
import 'support/resource_picker.dart';

import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:harness/shared/theme/app_icons.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/models/model_manager_controller.dart';
import 'package:harness/models/models_panel.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/swarm_catalog.dart';
import 'package:harness/theme/app_theme.dart' show AppColors;
import 'package:harness/usage/models_menu_controller.dart';
import 'package:harness/usage/remote_usage.dart';
import 'package:harness/usage/usage_accounts.dart';
import 'package:harness/usage/usage_window.dart';
import 'package:harness/ws/local_cli_discovery.dart';

import 'support/model_manager.dart';
import 'support/real_fonts.dart';
import 'swarm_screen_test.dart' show terminal;

/// One Codex subscription, as this computer's daemon reports it: its session fuller than its week.
ModelsMenuController _subscription() => ModelsMenuController(
  machines: () => const ['local'],
  readMachine: (_) async => MachineUsageRead(
    MachineUsageOutcome.answered,
    MachineUsage(
      machineName: 'This Mac',
      isLocal: true,
      readings: [
        ProviderUsage(
          provider: UsageProvider.codex,
          status: UsageStatus.ok,
          account: 'aabbccddeeff0011',
          fetchedAt: DateTime.now(),
          windows: const [
            UsageWindow(label: 'Session', usedPercent: 90),
            UsageWindow(label: kWeeklyWindowLabel, usedPercent: 8),
          ],
        ),
      ],
    ),
  ),
);

class _SubscriptionRows extends ModelsMenuController {
  _SubscriptionRows([
    this.entries = const [
      {
        'title': 'OpenAI',
        'account': 'abc123',
        'status': '100% used',
        'usedPercent': 100.0,
      },
      {'title': 'OpenAI', 'account': 'def456', 'status': 'Usage unavailable'},
    ],
  ]);
  final List<Map<String, Object?>> entries;
  @override
  List<Map<String, Object?>> get rows => entries;
  @override
  Future<void> refresh() async {}
}

void main() {
  setUpAll(() async {
    await loadRealFonts();
    await (FontLoader(
      'MaterialIcons',
    )..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'))).load();
    await (FontLoader('packages/lucide_icons_flutter/Lucide')..addFont(
          rootBundle.load('packages/lucide_icons_flutter/assets/lucide.ttf'),
        ))
        .load();
  });

  // A spent 5-hour window stops the account though its week is low (#6267): its row says Limited in the warning colour,
  // over the week's bar.
  testWidgets('a limited account says Limited, over its week', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(700, 500);
    addTearDown(tester.view.reset);
    final app = ModelManagerTestApp(ModelManagerConnection());
    final controller = ModelManagerController(app, poll: false);
    final now = DateTime.now();
    final subscriptions = ModelsMenuController(
      machines: () => const ['local'],
      now: () => now,
      readMachine: (_) async => MachineUsageRead(
        MachineUsageOutcome.answered,
        MachineUsage(
          machineName: 'This Mac',
          isLocal: true,
          readings: [
            ProviderUsage(
              provider: UsageProvider.claude,
              status: UsageStatus.ok,
              account: 'aabbccddeeff0011',
              fetchedAt: now,
              windows: [
                UsageWindow(
                  label: 'Session',
                  usedPercent: 100,
                  resetsAt: now.add(const Duration(minutes: 21, seconds: 30)),
                ),
                UsageWindow(
                  label: kWeeklyWindowLabel,
                  usedPercent: 8,
                  resetsAt: now.add(const Duration(days: 3, hours: 9)),
                ),
              ],
            ),
          ],
        ),
      ),
    );
    addTearDown(() {
      controller.dispose();
      subscriptions.dispose();
      app.dispose();
    });
    await subscriptions.refresh();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: SizedBox(
              width: 640,
              child: ModelsPanel(
                controller: controller,
                subscriptions: subscriptions,
                initialTab: ModelsTab.subscriptions,
                onClose: () {},
                onManage: () {},
              ),
            ),
          ),
        ),
      ),
    );
    final status = find.text('Limited · resets in 21m');
    expect(status, findsOneWidget);
    expect(tester.widget<Text>(status).style?.color, AppColors.warning);
    expect(find.textContaining('% used'), findsNothing);
    expect(
      find.byWidgetPredicate(
        (widget) => widget is LinearProgressIndicator && widget.value == .08,
      ),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'source tabs isolate rows, search each source, and keep counts on refresh',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(700, 800);
      addTearDown(tester.view.reset);
      final app = ModelManagerTestApp(ModelManagerConnection());
      final controller = ModelManagerController(app, poll: false);
      final subscriptions = _SubscriptionRows();
      addTearDown(() {
        controller.dispose();
        subscriptions.dispose();
        app.dispose();
      });
      var closed = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 640,
                child: ModelsPanel(
                  controller: controller,
                  subscriptions: subscriptions,
                  newModelIds: const {'qwen'},
                  initialTab: ModelsTab.subscriptions,
                  onClose: () => closed++,
                  onManage: () {},
                ),
              ),
            ),
          ),
        ),
      );
      expect(find.text('Subscriptions 2'), findsOneWidget);
      expect(find.text('Local 0'), findsOneWidget);
      expect(find.text('Shared 0'), findsOneWidget);
      expect(find.text('All 2'), findsOneWidget);
      expect(find.textContaining('Running '), findsNothing);
      expect(find.text('Account abc123'), findsOneWidget);
      expect(find.text('Account def456'), findsOneWidget);
      expect(find.text('100% used'), findsOneWidget);
      expect(find.text('This computer'), findsNothing);
      final search = find.byKey(const ValueKey('models-search'));
      await tester.enterText(search, 'ABC123');
      await tester.pump();
      expect(find.text('Account abc123'), findsOneWidget);
      expect(find.text('Account def456'), findsNothing);
      expect(find.text('Subscriptions 2'), findsOneWidget);
      await tester.enterText(search, 'missing');
      await tester.pump();
      expect(find.text('No matching subscriptions'), findsOneWidget);
      await tester.tap(find.byTooltip('Clear search'));
      await tester.tap(find.text('Shared 0'));
      await tester.pump();
      expect(find.text('Finding shared models…'), findsOneWidget);
      await tester.tap(find.text('Local 0'));
      await tester.pump();
      expect(find.text('Finding models that fit…'), findsOneWidget);
      await tester.tap(find.text('Shared 0'));
      app.stateOf('m')!.connectionStatus = ConnectionStatus.disconnected;
      await controller.refresh();
      await tester.pump();
      expect(
        find.text('Connect this computer to see its models.'),
        findsOneWidget,
      );
      expect(find.text('No shared models'), findsNothing);
      app.stateOf('m')!.connectionStatus = ConnectionStatus.connected;
      app.localInventory = {'models': [], 'busy': false};
      await tester.tap(find.text('Try again'));
      await tester.pump();
      // Read, and none: an empty list shows nothing (design doc, Type and language rule 7).
      expect(find.text('Finding shared models…'), findsNothing);
      expect(
        find.text('Connect this computer to see its models.'),
        findsNothing,
      );
      expect(find.text('No shared models'), findsNothing);
      await tester.tap(find.text('Local 0'));
      await tester.pump();
      expect(find.text('No compatible models found'), findsOneWidget);
      expect(find.text('Account abc123'), findsNothing);
      expect(find.textContaining('Downloaded'), findsNothing);
      await tester.enterText(
        find.byKey(const ValueKey('models-search')),
        'missing',
      );
      await tester.pump();
      expect(find.text('No matching models'), findsOneWidget);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
      final field = tester.widget<TextField>(
        find.byKey(const ValueKey('models-search')),
      );
      expect(
        field.controller!.selection,
        const TextSelection(baseOffset: 0, extentOffset: 7),
      );
      await tester.tap(find.byTooltip('Clear search'));
      await tester.pump();
      expect(find.byTooltip('Clear search'), findsNothing);
      expect(find.text('No matching models'), findsNothing);
      expect(field.focusNode!.hasFocus, isTrue);
      await tester.tap(find.text('Shared 0'));
      await tester.pump();
      expect(find.text('No shared models'), findsNothing);
      app.inventory = const GridModels(
        gridName: 'home',
        models: [],
        grids: [
          GridSection(
            name: 'Team',
            own: false,
            models: [GridModel(id: 'Shared Qwen', node: 'Team computer')],
          ),
        ],
      );
      app.localInventory = modelInventory();
      await controller.refresh(force: true);
      await tester.pump();
      expect(find.text('Local 5'), findsOneWidget);
      expect(find.text('Shared 1'), findsOneWidget);
      expect(find.text('Team'), findsOneWidget);
      expect(find.text('Shared Qwen'), findsOneWidget);
      expect(find.text('Team computer'), findsOneWidget);
      expect(find.text('New'), findsNothing);
      expect(find.text('Qwen3.8-27B'), findsNothing);
      await tester.enterText(search, 'TEAM COMPUTER');
      await tester.pump();
      expect(find.text('Shared Qwen'), findsOneWidget);
      await tester.enterText(search, 'missing');
      await tester.pump();
      expect(find.text('No matching models'), findsOneWidget);
      await tester.tap(find.byTooltip('Clear search'));
      await tester.tap(find.text('Local 5'));
      await tester.pump();
      expect(find.text('gemma-4-12B'), findsOneWidget);
      expect(find.text('Qwen3.8-27B'), findsOneWidget);
      expect(find.text('New'), findsOneWidget);
      expect(find.text('7.3 GB'), findsOneWidget);
      expect(find.text('16.2 GB'), findsOneWidget);
      expect(find.textContaining(' on disk'), findsNothing);
      expect(find.textContaining(' download'), findsNothing);
      expect(find.text('Shared Qwen'), findsNothing);
      app.localReadFails = true;
      await controller.refresh();
      await tester.pump();
      expect(find.text('Models are unavailable. Try again.'), findsOneWidget);
      expect(
        tester
            .widget<IconButton>(
              find.byKey(const ValueKey('model-action-gemma')),
            )
            .onPressed,
        isNull,
      );
      app.localReadFails = false;
      await tester.tap(find.text('Try again'));
      await tester.pump();
      expect(find.text('Models are unavailable. Try again.'), findsNothing);
      app.inventory = const GridModels.unreachable();
      await controller.refresh(force: true);
      await tester.tap(find.byKey(const ValueKey('models-tab-shared')));
      await tester.pump();
      expect(find.text('Shared models are unavailable.'), findsOneWidget);
      expect(find.text('No shared models'), findsNothing);
      app.inventory = const GridModels(gridName: 'home', models: []);
      await tester.tap(find.text('Try again'));
      await tester.pump();
      expect(find.text('Shared models are unavailable.'), findsNothing);
      expect(find.text('No shared models'), findsNothing);
      await tester.tap(find.byTooltip('Close Models'));
      expect(closed, 1);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets(
    'a download under way can be cancelled, the one action open while it runs',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(700, 800);
      addTearDown(tester.view.reset);
      final app = ModelManagerTestApp(ModelManagerConnection());
      final controller = ModelManagerController(app, poll: false);
      final subscriptions = _SubscriptionRows();
      addTearDown(() {
        controller.dispose();
        subscriptions.dispose();
        app.dispose();
      });
      // Nothing downloading: Cancel asks the daemon nothing.
      await controller.refresh();
      await controller.cancelDownload(controller.localModels.first);
      expect(app.actions, isEmpty);
      app.localInventory = modelInventory(scenario: 'downloading');
      await controller.refresh();
      expect(controller.downloading(controller.localModels.first), isTrue);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 640,
                child: ModelsPanel(
                  controller: controller,
                  subscriptions: subscriptions,
                  onClose: () {},
                  onManage: () {},
                ),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Local 5'));
      await tester.pump();
      // In place of the spinner: the download can be cancelled, though every other action waits.
      final cancel = find.byKey(const ValueKey('model-cancel-qwen'));
      expect(cancel, findsOneWidget);
      expect(
        find.bySemanticsLabel('Cancel downloading Qwen3.8-27B'),
        findsOneWidget,
      );
      expect(
        tester
            .widget<IconButton>(
              find.byKey(const ValueKey('model-action-gemma')),
            )
            .onPressed,
        isNull,
      );
      await tester.tap(cancel);
      await tester.pump();
      expect(app.actions, [(machine: 'm', model: 'qwen', start: false)]);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('download, play and pause reflect file and engine state', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(700, 800);
    addTearDown(tester.view.reset);
    final app = ModelManagerTestApp(ModelManagerConnection());
    final controller = ModelManagerController(app, poll: false);
    final subscriptions = _SubscriptionRows();
    addTearDown(() {
      controller.dispose();
      subscriptions.dispose();
      app.dispose();
    });
    for (final state in ['available', 'downloaded', 'running']) {
      final running = state == 'running';
      app.localInventory = modelInventory(
        scenario: running ? 'ready' : 'first',
      );
      (app.localInventory['models'] as List).first['state'] = state;
      await controller.refresh();
      app.actionReply = Completer<Map<String, dynamic>>();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 640,
                child: ModelsPanel(
                  controller: controller,
                  subscriptions: subscriptions,
                  onClose: () {},
                  onManage: () {},
                ),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Local 5'));
      await tester.pump();
      final control = find.byKey(const ValueKey('model-action-qwen'));
      expect(
        find.descendant(
          of: control,
          matching: find.byIcon(switch (state) {
            'running' => AppIcons.pause,
            'downloaded' => AppIcons.play,
            _ => AppIcons.download,
          }),
        ),
        findsOneWidget,
      );
      expect(tester.getSize(control), const Size(40, 40));
      expect(
        find.byTooltip(
          running
              ? 'Pause Qwen3.8-27B and free memory. The download is kept.'
              : state == 'downloaded'
              ? 'Start Qwen3.8-27B'
              : 'Download and start Qwen3.8-27B',
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('model-action-gemma')),
          matching: find.byIcon(AppIcons.play),
        ),
        findsOneWidget,
      );
      expect(find.byTooltip('Start gemma-4-12B'), findsOneWidget);
      await tester.tap(control);
      await tester.pump();
      expect(find.text(running ? 'Stopping' : 'Starting'), findsOneWidget);
      expect(control, findsNothing);
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(
        tester
            .widget<IconButton>(
              find.byKey(const ValueKey('model-action-gemma')),
            )
            .onPressed,
        isNull,
      );
      app.actionReply!.complete({'error': 'Operation refused'});
      await tester.pump();
      expect(app.actions.last.start, !running);
    }
    app.localInventory = modelInventory(scenario: 'ready');
    for (final seconds in [60, 65]) {
      (app.localInventory['models'] as List).first['windowSeconds'] = seconds;
      await controller.refresh();
      await tester.pump();
      expect(
        find.text(
          '16.2 GB · 17.6 tok/s · 42 requests / ${seconds == 60 ? '1m' : '65s'}',
        ),
        findsOneWidget,
      );
    }
    (app.localInventory['models'] as List).first['requests'] = 1;
    await controller.refresh();
    await tester.pump();
    expect(find.text('16.2 GB · 17.6 tok/s · 1 request / 65s'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('source changes preserve downloads and open at the top', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(700, 420);
    addTearDown(tester.view.reset);
    final app = ModelManagerTestApp(ModelManagerConnection());
    final controller = ModelManagerController(app, poll: false);
    final subscriptions = _SubscriptionRows([]);
    addTearDown(() {
      controller.dispose();
      subscriptions.dispose();
      app.dispose();
    });
    await controller.refresh();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ModelsPanel(
            controller: controller,
            subscriptions: subscriptions,
            initialTab: ModelsTab.local,
            onClose: () {},
            onManage: () {},
          ),
        ),
      ),
    );
    await tester.tap(find.byKey(const ValueKey('model-action-qwen')));
    await tester.pump();
    expect(find.text('Downloading · 42%'), findsOneWidget);
    await tester.drag(
      find.byKey(const ValueKey(ModelsTab.local)),
      const Offset(0, -500),
    );
    await tester.pump(const Duration(seconds: 1));
    expect(find.text('Downloading · 42%').hitTestable(), findsNothing);
    await tester.tap(find.text('Subscriptions 0'));
    await tester.pump();
    // An empty list shows nothing (design doc, Type and language rule 7).
    expect(find.text('No subscriptions'), findsNothing);
    expect(find.text('Downloading · 42%'), findsNothing);
    await tester.tap(find.text('Local 5'));
    await tester.pump();
    expect(find.text('Downloading · 42%').hitTestable(), findsOneWidget);
    expect(app.actions, hasLength(1));
    expect(controller.busy, isTrue);
    // While it downloads, the download can be cancelled: a Cancel in place of the spinner.
    expect(find.byKey(const ValueKey('model-cancel-qwen')), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsNothing);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'the one-time invitation leads to discovery, and a started model gets no toast',
    (tester) async {
      final app = ModelManagerTestApp(ModelManagerConnection());
      app.stateOf('m')!.agents = [
        const Agent(id: 'work', name: 'Work', engine: 'codex'),
      ];
      final controller = ModelManagerController(app, poll: false);
      addTearDown(() {
        controller.dispose();
        app.dispose();
      });
      controller.start();
      await controller.prepare();
      await controller.refresh();
      var opens = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: LocalModelInvitation(
              controller: controller,
              onOpen: () => opens++,
            ),
          ),
        ),
      );
      expect(find.text('Run AI on this computer'), findsOneWidget);
      await tester.tap(find.text('Explore models'));
      expect(opens, 1);
      await tester.tap(find.byTooltip('Dismiss'));
      await tester.pump();
      expect(find.text('Run AI on this computer'), findsNothing);
      // A model that has just started gets no toast — its row in the Models
      // overview is where it is shown.
      app.localInventory = modelInventory(scenario: 'ready');
      await controller.refresh();
      await tester.pump();
      expect(controller.readyModel?.name, 'Qwen3.8-27B');
      expect(find.text('Qwen3.8-27B is running'), findsNothing);
      expect(
        find.text('Select it from the model picker in a session.'),
        findsNothing,
      );
      expect(
        find.descendant(
          of: find.byType(LocalModelInvitation),
          matching: find.byType(Material),
        ),
        findsNothing,
      );
      expect(app.sent, isEmpty);
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pumpWidget(const SizedBox());
    },
  );

  for (final brightness in [Brightness.dark, Brightness.light]) {
    for (final scenario in [
      'first',
      'downloading',
      'ready',
      'error',
      'narrow',
    ]) {
      testWidgets('Models $scenario in ${brightness.name}', (tester) async {
        final narrow = scenario == 'narrow';
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = narrow
            ? const Size(360, 500)
            : const Size(700, 780);
        addTearDown(tester.view.reset);
        final previous = grid.AppTheme.brightness.value;
        grid.AppTheme.brightness.value = brightness;
        addTearDown(() => grid.AppTheme.brightness.value = previous);
        final app = ModelManagerTestApp(ModelManagerConnection());
        final controller = ModelManagerController(app, poll: false);
        final subscriptions = _subscription();
        addTearDown(() {
          controller.dispose();
          subscriptions.dispose();
          app.dispose();
        });
        await subscriptions.refresh();
        app.localInventory = modelInventory(scenario: scenario);
        await controller.refresh();
        var manages = 0, closes = 0;
        final boundary = GlobalKey();
        await tester.pumpWidget(
          RepaintBoundary(
            key: boundary,
            child: MaterialApp(
              debugShowCheckedModeBanner: false,
              theme: grid.buildAppTheme(brightness: brightness),
              builder: (context, child) => MediaQuery(
                data: MediaQuery.of(context)
                    .copyWith(textScaler: TextScaler.linear(narrow ? 1.7 : 1)),
                child: child!,
              ),
              home: Scaffold(
                body: Center(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: SizedBox(
                      width: 640,
                      child: ModelsPanel(
                        controller: controller,
                        subscriptions: subscriptions,
                        onClose: () => closes++,
                        onManage: () => manages++,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.ensureVisible(find.text('Local 5'));
        await tester.tap(find.text('Local 5'));
        await tester.pump();
        await tester.runAsync(() async {
          for (final asset in [
            'assets/model-icons/qwen.png',
            'assets/model-icons/gemma.png',
            'assets/model-icons/openai.png',
          ]) {
            await precacheImage(
              AssetImage(asset),
              tester.element(find.byType(ModelsPanel)),
            );
          }
        });
        await tester.pump(const Duration(milliseconds: 300));
        expect(tester.takeException(), isNull);
        expect(find.text('Models'), findsOneWidget);
        expect(find.text('Chat'), findsNothing);
        expect(find.text('Use'), findsNothing);
        expect(find.widgetWithText(TextButton, 'Start'), findsNothing);
        expect(find.widgetWithText(TextButton, 'Stop'), findsNothing);
        expect(find.text('Set up local model'), findsNothing);
        expect(find.textContaining('Downloaded'), findsNothing);
        expect(find.textContaining('Running ·'), findsNothing);
        if (scenario == 'downloading') {
          expect(find.text('Downloading · 42%'), findsOneWidget);
          expect(
            find.byWidgetPredicate(
              (widget) =>
                  widget is LinearProgressIndicator && widget.value == .42,
            ),
            findsOneWidget,
          );
        }
        if (scenario == 'ready') {
          expect(find.byIcon(AppIcons.pause), findsOneWidget);
          expect(
            find.text('16.2 GB · 17.6 tok/s · 42 requests / 24h'),
            findsOneWidget,
          );
        }
        if (scenario == 'error') {
          expect(
            find.text('The download stopped. Start again to resume.'),
            findsOneWidget,
          );
        }
        final output = Platform.environment['HARNESS_MODELS_CAPTURE_DIR'];
        Future<void> capture(String name) async {
          if (output == null) return;
          await tester.runAsync(() async {
            final rendered =
                boundary.currentContext!.findRenderObject()
                    as RenderRepaintBoundary;
            final image = await rendered.toImage(pixelRatio: 2);
            final bytes = await image.toByteData(
              format: ui.ImageByteFormat.png,
            );
            await Directory(output).create(recursive: true);
            await File('$output/${brightness.name}-$name.png')
                .writeAsBytes(bytes!.buffer.asUint8List());
            image.dispose();
          });
        }

        await capture(scenario);
        if (scenario == 'first') {
          await tester.tap(find.byKey(const ValueKey('model-action-qwen')));
          await tester.pump();
          expect(app.actions.single.start, isTrue);
          expect(app.sent, isEmpty);
          expect(app.panes, isEmpty);
          expect(closes, 0);
          await tester.enterText(
            find.byKey(const ValueKey('models-search')),
            'gpt',
          );
          await tester.pump();
          expect(find.text('gpt-oss-20b'), findsOneWidget);
          expect(find.text('Qwen3.8-27B'), findsNothing);
        }
        if (scenario == 'ready') {
          await tester.tap(find.text('Subscriptions 1'));
          await tester.pump();
          expect(find.text('OpenAI'), findsOneWidget);
          // The week, as used: the word, the number and the bar say the same, never the session's 90 or a 92 left
          // (#6267).
          expect(find.text('8% used'), findsOneWidget);
          expect(
            find.byWidgetPredicate(
              (widget) =>
                  widget is LinearProgressIndicator && widget.value == .08,
            ),
            findsOneWidget,
          );
          expect(find.textContaining(RegExp('90|92|left')), findsNothing);
          expect(find.text('Qwen3.8-27B'), findsNothing);
          expect(find.text('gemma-4-12B'), findsNothing);
          await capture('subscriptions');
        }
        await tester.tap(find.text('Your models'));
        expect(manages, 1);
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pump();
        expect(closes, 1);
        await tester.pumpWidget(const SizedBox());
      });
    }
  }

  testWidgets('Models opens beside the monitor and preserves the workspace', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1200, 760);
    addTearDown(tester.view.reset);
    final previous = grid.AppTheme.brightness.value;
    grid.AppTheme.brightness.value = Brightness.dark;
    addTearDown(() => grid.AppTheme.brightness.value = previous);
    final app = ModelManagerTestApp(ModelManagerConnection());
    app.stateOf('m')!.localEndpoint = LocalCliEndpoint(
      computerId: 'preview-computer',
      wsUri: Uri.parse('ws://fixture.invalid'),
      protocolVersion: 1,
      terminalProtocolVersion: 3,
    );
    app.stateOf('m')!.agents = [
      const Agent(id: 'work', name: 'Build the next thing', engine: 'codex'),
    ];
    app.localInventory['models'] = [
      ...app.localInventory['models'] as List,
      for (var i = 0; i < 8; i++)
        {
          'id': 'extra-$i',
          'name': 'Additional model $i',
          'state': 'available',
          'sizeBytes': 4 * 1024 * 1024 * 1024,
          'canStart': true,
        },
    ];
    final session = terminal('work', [])..agentName = 'Build the next thing';
    session.terminal.write(
      '  Ready when you are.\r\n\r\n'
      '  Ask me to build, fix, or explore something.\r\n',
    );
    app.adoptSessionForTest(session);
    app.renameSwarm(app.activeSwarmId, 'My project');
    final projects = SwarmProjectStore();
    final subscriptions = _subscription();
    var appDisposed = false;
    addTearDown(() {
      projects.dispose();
      if (!appDisposed) {
        subscriptions.dispose();
        app.dispose();
      }
    });
    final boundary = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: boundary,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          home: SwarmScreen(
            notifier: app,
            nativeTabs: false,
            projectStore: projects,
            modelsMenu: subscriptions,
          ),
        ),
      ),
    );
    final tab = app.activeSwarmId;
    final panes = app.panes.map((pane) => pane.id).toList();
    app.modelManager.start();
    await app.modelManager.refresh();
    await tester.pump();
    expect(find.text('Explore models'), findsNothing);
    await openWorkspaceTool(tester, 'models');
    await tester.pump();
    await tester.enterText(resourceField, ':Qwen3.8-27B');
    await tester.pump();
    await selectResource(tester, 'model:local:qwen');
    await tester.pump();
    expect(find.text('Qwen3.8-27B'), findsWidgets);
    expect(resourceSearch(tester).isModelMode, isTrue);
    expect(tester.getSize(resourceScope(':')).height, greaterThan(300));
    expect(tester.getRect(resourceScope(':')).top, greaterThan(24));
    expect(tester.getRect(resourceScope(':')).bottom, lessThan(760));
    tester.view.physicalSize = const Size(1200, 480);
    await tester.pump();
    expect(tester.getRect(resourceScope(':')).bottom, lessThan(480));
    expect(find.byKey(const ValueKey('search-action-list')), findsNothing);
    expect(tester.takeException(), isNull);
    tester.view.physicalSize = const Size(1200, 760);
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pump();
    await openWorkspaceTool(tester, 'models');
    await tester.pump();
    await tester.runAsync(() async {
      for (final asset in [
        'assets/engine-icons/codex.png',
        'assets/harnesses.png',
        'assets/models.png',
        'assets/model-icons/qwen.png',
        'assets/model-icons/gemma.png',
        'assets/model-icons/openai.png',
        'assets/store/polymath.png',
      ]) {
        await precacheImage(
          AssetImage(asset),
          tester.element(resourceScope(':')),
        );
      }
    });
    await tester.pump(const Duration(milliseconds: 300));
    final panel = tester.getRect(resourceScope(':'));
    expect(panel.right, lessThanOrEqualTo(1200));
    expect(panel.top, greaterThan(0));
    expect(panel.width, 1120);
    expect(find.byType(Dialog), findsNothing);
    expect(resourceSearch(tester).isModelMode, isTrue);
    // The top-5 catalog model stays visible without pressing "Get models".
    expect(
      resourceSearch(tester).rows
          .any((row) => row.modelId == 'model:local:qwen'),
      isTrue,
    );
    expect(
      resourceSearch(tester).rows
          .any(resourceSearch(tester).isModelDownloadsRow),
      isTrue,
    );
    expect(find.text('Run AI on this computer'), findsNothing);
    expect(app.activeSwarmId, tab);
    expect(app.panes.map((pane) => pane.id), panes);
    expect(tester.takeException(), isNull);

    final output = Platform.environment['HARNESS_MODELS_CAPTURE_DIR'];
    if (output != null) {
      await tester.runAsync(() async {
        final rendered =
            boundary.currentContext!.findRenderObject()
                as RenderRepaintBoundary;
        final image = await rendered.toImage(pixelRatio: 2);
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        await File('$output/workspace.png')
            .writeAsBytes(bytes!.buffer.asUint8List());
        image.dispose();
      });
    }
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pump();
    expect(resourceScope(':'), findsNothing);
    await openWorkspaceTool(tester, 'models');
    await tester.pump();
    await tester.tapAt(const Offset(3, 400));
    await tester.pump();
    expect(resourceScope(':'), findsNothing);
    expect(app.activeSwarmId, tab);
    expect(app.panes.map((pane) => pane.id), panes);
    await tester.pumpWidget(const SizedBox());
    // Opening Models again within the minute left a trailing usage read waiting.
    subscriptions.dispose();
    app.dispose();
    appDisposed = true;
  });
}
