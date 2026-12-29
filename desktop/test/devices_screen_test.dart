import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/devices/device_settings.dart';
import 'package:harness/devices/device_artwork.dart';
import 'package:harness/devices/device_hosts.dart';
import 'package:harness/devices/devices_controller.dart';
import 'package:harness/devices/devices_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/widgets/app_select_field.dart';
import 'package:harness/state/dial_status.dart';

import 'devices_controller_test.dart' show deviceStatus, report;
import 'support/real_fonts.dart';
import 'swarm_state_test.dart' show MemoryStore;

void main() {
  setUpAll(() async {
    await loadRealFonts();
    if (Platform.isMacOS) {
      final bytes = ByteData.sublistView(
        await File('/System/Library/Fonts/SFNS.ttf').readAsBytes(),
      );
      for (final family in ['.AppleSystemUIFont', 'SF Pro Text', 'Roboto']) {
        await (FontLoader(family)..addFont(Future.value(bytes))).load();
      }
    }
    final iconBytes = await rootBundle.load(
      'packages/lucide_icons_flutter/assets/lucide.ttf',
    );
    await (FontLoader(
      'packages/lucide_icons_flutter/Lucide400',
    )..addFont(Future.value(iconBytes))).load();
  });

  Future<void> pump(
    WidgetTester tester,
    DevicesController controller, {
    Brightness brightness = Brightness.light,
    Size size = const Size(1280, 940),
    double scale = 1,
    GlobalKey? capture,
    Future<bool> Function(Uri)? shop,
  }) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    grid.AppTheme.brightness.value = brightness;
    await tester.pumpWidget(
      RepaintBoundary(
        key: capture,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: grid.buildAppTheme(brightness: brightness),
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context)
                .copyWith(textScaler: TextScaler.linear(scale)),
            child: grid.BrightnessScope(child: child!),
          ),
          home: Scaffold(
            body: DevicesScreen(controller: controller, openShop: shop),
          ),
        ),
      ),
    );
    await tester.runAsync(() async {
      final context = tester.element(find.byType(DevicesScreen));
      await Future.wait([
        for (final image in ['front', 'side', 'desk'])
          precacheImage(
            AssetImage('assets/devices/harness-$image.webp'),
            context,
          ),
        precacheImage(
          const AssetImage('assets/devices/harness-square.png'),
          context,
        ),
      ]);
    });
    await tester.pumpAndSettle();
  }

  Future<void> capture(WidgetTester tester, GlobalKey key, String name) async {
    final output = Platform.environment['HARNESS_DEVICES_CAPTURE_DIR'];
    if (output == null) return;
    final render =
        key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    await tester.runAsync(() async {
      final image = await render.toImage(pixelRatio: 1);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      await Directory(output).create(recursive: true);
      await File('$output/$name.png').writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
    });
  }

  Future<DevicesController> fleet(DialState dial) async {
    final controller = DevicesController(
      dial: dial,
      accountId: 'review',
      storage: MemoryStore(),
      sendSettings: (_, _) async => true,
    );
    await controller.load();
    report(dial, [
      for (var i = 0; i < 5; i++) deviceStatus('$i', attached: i != 4),
    ]);
    const names = [
      'Studio',
      'Home office',
      'Design desk',
      'Workshop',
      'Travel',
    ];
    for (var i = 0; i < 5; i++) {
      controller.rename(
        controller.devices[i].key,
        names[i],
        i < 2 ? HarnessDeviceModel.harness : HarnessDeviceModel.pro,
      );
    }
    return controller;
  }

  for (final brightness in Brightness.values) {
    testWidgets('${brightness.name} two round devices and one square device', (
      tester,
    ) async {
      final dial = DialState();
      final controller = DevicesController(
        dial: dial,
        accountId: 'mixed-hardware',
        sendSettings: (_, _) async => true,
      );
      await controller.load();
      final first = deviceStatus('round-one');
      final second = deviceStatus('round-two');
      // The connected square unit's older firmware sends its explicit hardware
      // identity without settings. It must still get the correct photograph.
      const square = DialStatus(
        attached: true,
        id: 'square',
        mac: '00:11:22:33:44:55',
        hw: 'harness-pro',
      );
      report(dial, [first, second, square]);
      // A user-selected retail label must not turn a reported round screen
      // into a square enclosure.
      controller.rename(
        controller.devices[1].key,
        'Round two',
        HarnessDeviceModel.pro,
      );
      final key = GlobalKey();
      await pump(tester, controller, brightness: brightness, capture: key);
      for (var i = 0; i < 3; i++) {
        final card = find.byKey(
          ValueKey('device-card-${controller.devices[i].key}'),
        );
        final artwork = tester.widget<DeviceArtwork>(
          find.descendant(of: card, matching: find.byType(DeviceArtwork)),
        );
        expect(artwork.square, i == 2);
      }
      await tester.tap(
        find.byKey(ValueKey('device-card-${controller.devices.last.key}')),
      );
      await tester.pumpAndSettle();
      expect(
        find.image(const AssetImage('assets/devices/harness-square.png')),
        findsNWidgets(2),
      );
      expect(tester.takeException(), isNull);
      controller.rename(
        controller.devices[1].key,
        'Round two',
        HarnessDeviceModel.harness,
      );
      controller.rename(
        controller.devices.last.key,
        'Square unit',
        HarnessDeviceModel.pro,
      );
      await tester.pumpAndSettle();
      await capture(tester, key, '${brightness.name}-mixed-hardware');

      // Shape also works without a retail SKU, using the same resolution as
      // the round units. Firmware's explicit shape is the authority.
      report(dial, [
        first,
        second,
        DialStatus.fromJson({
          'attached': true,
          'id': square.id,
          'mac': square.mac,
          'hw': 'unknown-board',
          'settings': {...first.settings!.toJson(), 'round': false},
        }),
      ]);
      await tester.pumpAndSettle();
      expect(
        find.image(const AssetImage('assets/devices/harness-square.png')),
        findsNWidgets(2),
      );
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    });

    for (final empty in [false, true]) {
      testWidgets(
        '${brightness.name} ${empty ? 'empty' : 'five-device'} product view',
        (tester) async {
          final dial = DialState();
          final controller = empty
              ? DevicesController(
                  dial: dial,
                  accountId: 'review',
                  sendSettings: (_, _) async => true,
                )
              : await fleet(dial);
          final key = GlobalKey();
          await pump(tester, controller, brightness: brightness, capture: key);
          expect(tester.takeException(), isNull);
          expect(find.text('Shop'), findsOneWidget);
          if (!empty) {
            // Five known devices, four plugged in: the unplugged Travel Pro
            // has no card, and the count is of the plugged-in ones.
            expect(find.text('4 devices'), findsOneWidget);
            expect(find.text('Travel'), findsNothing);
            expect(find.text('Harness Pro'), findsNWidgets(2));
            expect(find.text('Faces'), findsOneWidget);
          }
          await capture(
            tester,
            key,
            '${brightness.name}-${empty ? 'empty' : 'devices'}',
          );
          await tester.pumpWidget(const SizedBox());
          controller.dispose();
          dial.dispose();
        },
      );
    }
  }

  testWidgets('a Max shows its bar picture on its card and beside it; a Pro '
      'keeps its square photograph', (tester) async {
    final dial = DialState();
    final controller = DevicesController(
      dial: dial,
      accountId: 'max-bar',
      sendSettings: (_, _) async => true,
    );
    await controller.load();
    report(dial, [
      deviceStatus('max', board: 'max', round: false),
      deviceStatus('pro', board: 'pro', round: false),
    ]);
    await pump(tester, controller);
    final [max, pro] = controller.devices;
    final bar = find.byKey(const Key('device-artwork-bar'));
    final square = find.image(
      const AssetImage('assets/devices/harness-square.png'),
    );
    Finder onCard(HarnessDevice device, Finder what) => find.descendant(
      of: find.byKey(ValueKey('device-card-${device.key}')),
      matching: what,
    );

    await tester.tap(find.byKey(ValueKey('device-card-${max.key}')));
    await tester.pumpAndSettle();
    // The Max's card and the showcase beside it: the bar, never the square photograph.
    expect(onCard(max, bar), findsOneWidget);
    expect(onCard(max, square), findsNothing);
    expect(bar, findsNWidgets(2));
    expect(onCard(pro, square), findsOneWidget);
    expect(square, findsOneWidget);

    await tester.tap(find.byKey(ValueKey('device-card-${pro.key}')));
    await tester.pumpAndSettle();
    expect(square, findsNWidgets(2));
    expect(bar, findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
    dial.dispose();
  });

  testWidgets('the facts line leaves out a display size the firmware did '
      'not report', (tester) async {
    final dial = DialState();
    final controller = DevicesController(
      dial: dial,
      accountId: 'facts',
      sendSettings: (_, _) async => true,
    );
    await controller.load();
    final round = deviceStatus('round');
    // Pro firmware before #4849 reports face 0.
    final pro = DialStatus.fromJson({
      'attached': true,
      'id': 'pro',
      'mac': '00:11:22:33:44:66',
      'fw': '0.1.21',
      'hw': 'harness-pro',
      'board': 'pro',
      'settings': {...round.settings!.toJson(), 'face': 0, 'round': false},
    });
    report(dial, [round, pro]);
    await pump(tester, controller);
    Future<void> select(String id) async {
      final device = controller.devices.firstWhere((d) => d.status.id == id);
      await tester.tap(find.byKey(ValueKey('device-card-${device.key}')));
      await tester.pumpAndSettle();
    }

    await select('pro');
    expect(find.text('Firmware 0.1.21'), findsOneWidget);
    expect(find.textContaining('px display'), findsNothing);
    await select('round');
    expect(find.text('Firmware 0.0.101 · 466 px display'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
    dial.dispose();
  });

  testWidgets(
    'unreachable computers have no cards or errors and return with saved names',
    (tester) async {
      final hosts = DeviceHosts();
      const inventory = [
        DeviceHost(id: 'local', name: 'This Mac', online: true, local: true),
        DeviceHost(id: 'remote', name: 'Remote Mac', online: true),
      ];
      hosts.reconcile(inventory);
      final controller = DevicesController(
        hosts: hosts,
        accountId: 'review',
        sendHostSettings: (_, _, _) async => true,
      );
      await controller.load();
      hosts.receive('local', deviceStatus('local'));
      hosts.receive('remote', deviceStatus('remote'));
      final remote = controller.devices.firstWhere(
        (device) => device.machineId == 'remote',
      );
      controller.rename(remote.key, 'Studio dial', HarnessDeviceModel.pro);
      await pump(tester, controller);
      await tester.tap(find.byKey(ValueKey('device-card-${remote.key}')));
      await tester.pumpAndSettle();
      expect(find.text('2 devices'), findsOneWidget);

      for (final reason in [
        'Couldn’t reach Remote Mac.',
        'Link this computer in Machines.',
        'Update Harness on Remote Mac.',
      ]) {
        hosts.failed('remote', reason);
        await tester.pumpAndSettle();
        expect(find.byKey(ValueKey('device-card-${remote.key}')), findsNothing);
        expect(find.textContaining(reason), findsNothing);
        expect(find.text('1 device'), findsOneWidget);
        expect(find.text('Studio dial'), findsNothing);
        expect(find.text('Remote Mac'), findsNothing);
        hosts.receive('remote', deviceStatus('remote'));
        await tester.pumpAndSettle();
        expect(
          find.byKey(ValueKey('device-card-${remote.key}')),
          findsOneWidget,
        );
        expect(controller.device(remote.key)!.name, 'Studio dial');
      }

      hosts.reconcile([
        const DeviceHost(
          id: 'local',
          name: 'This Mac',
          online: false,
          local: true,
        ),
        const DeviceHost(id: 'remote', name: 'Remote Mac', online: false),
      ]);
      await tester.pumpAndSettle();
      // Back with none connected, the page shows nothing but its header's
      // Add device (design doc, Type and language rule 7).
      expect(find.text('No devices connected'), findsNothing);
      expect(find.text('Add device'), findsOneWidget);
      expect(find.textContaining('Computer offline'), findsNothing);
      expect(find.byType(DeviceSettingsPanel), findsNothing);
      expect(
        controller.devices,
        hasLength(2),
        reason: 'Names are retained for reconnection',
      );
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      hosts.dispose();
    },
  );

  testWidgets('narrow layouts and 200 percent text remain scrollable', (
    tester,
  ) async {
    final dial = DialState();
    final controller = await fleet(dial);
    final key = GlobalKey();
    await pump(
      tester,
      controller,
      size: const Size(620, 800),
      scale: 2,
      capture: key,
    );
    expect(tester.takeException(), isNull);
    final settings = find.byType(DeviceSettingsPanel);
    await tester.ensureVisible(settings);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await capture(tester, key, 'narrow-enlarged');
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
    dial.dispose();
  });

  testWidgets('a Pro shows exactly Brightness, Sound and Voice language', (
    tester,
  ) async {
    final dial = DialState();
    final controller = DevicesController(
      dial: dial,
      accountId: 'a',
      sendSettings: (_, _) async => true,
    );
    await controller.load();
    final pro = DialStatus.fromJson({
      'attached': true,
      'id': 'pro',
      'mac': 'aa:bb:cc:dd',
      'fw': '0.0.1',
      'hw': 'harness-pro',
      'board': 'pro',
      'settings': {
        'brightness': 70,
        'character': 2,
        'face': 720,
        'round': false,
        'muted': false,
        'quiet': false,
        'straightTitle': true,
        'focusFace': true,
        'scrollReversed': false,
        'voiceLang': 'en',
      },
    });
    expect(pro.board, 'pro');
    report(dial, [pro, deviceStatus('round')]);
    await pump(tester, controller);
    Future<void> select(int i) async {
      await tester.tap(
        find.byKey(ValueKey('device-card-${controller.devices[i].key}')),
      );
      await tester.pumpAndSettle();
    }

    await select(0);
    for (final t in ['Brightness', 'Sound', 'Voice language']) {
      expect(find.text(t), findsOneWidget, reason: t);
    }
    for (final t in ['Reverse scrolling', 'Faces']) {
      expect(find.text(t), findsNothing, reason: t);
    }
    expect(find.byKey(const Key('devices-faces')), findsNothing);
    expect(find.textContaining('Pet'), findsNothing);

    await select(1);
    for (final t in [
      'Brightness',
      'Sound',
      'Voice language',
      'Reverse scrolling',
      'Faces',
    ]) {
      expect(find.text(t), findsOneWidget, reason: t);
    }
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
    dial.dispose();
  });

  testWidgets(
    'a Max shows Brightness and Voice language; a new Pro shows Harness Pro',
    (tester) async {
      final dial = DialState();
      final controller = DevicesController(
        dial: dial,
        accountId: 'a',
        sendSettings: (_, _) async => true,
      );
      await controller.load();
      const settings = {
        'brightness': 70,
        'character': 2,
        'face': 720,
        'round': false,
        'muted': false,
        'quiet': false,
        'straightTitle': true,
        'focusFace': true,
        'scrollReversed': false,
        'voiceLang': 'en',
      };
      final max = DialStatus.fromJson({
        'attached': true,
        'id': 'max',
        'mac': 'aa:bb:cc:ee',
        'fw': '0.0.1',
        'hw': 'harness-max',
        'board': 'max',
        'settings': settings,
      });
      final pro = DialStatus.fromJson({
        'attached': true,
        'id': 'pro',
        'mac': 'aa:bb:cc:dd',
        'fw': '0.0.1',
        'hw': 'harness-pro',
        'board': 'pro',
        'settings': settings,
      });
      report(dial, [max, pro]);
      await pump(tester, controller);
      Future<void> select(int i) async {
        await tester.tap(
          find.byKey(ValueKey('device-card-${controller.devices[i].key}')),
        );
        await tester.pumpAndSettle();
      }

      await select(0);
      // The list row's model, and the detail line it heads.
      expect(find.textContaining('Harness Max'), findsNWidgets(2));
      expect(find.text('Harness Max'), findsOneWidget);
      expect(find.textContaining('Harness Max · '), findsOneWidget);
      for (final t in ['Brightness', 'Voice language']) {
        expect(find.text(t), findsOneWidget, reason: t);
      }
      for (final t in [
        'Sound',
        'Reverse scrolling',
        'Still companion',
        'Faces',
      ]) {
        expect(find.text(t), findsNothing, reason: t);
      }
      expect(find.byKey(const Key('devices-faces')), findsNothing);
      expect(find.textContaining('Pet'), findsNothing);

      await select(1);
      expect(find.textContaining('Harness Pro · '), findsOneWidget);
      for (final t in ['Brightness', 'Sound', 'Voice language']) {
        expect(find.text(t), findsOneWidget, reason: t);
      }
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    },
  );

  testWidgets('A Pro that still reports a uiSkin shows no Interface choice', (
    tester,
  ) async {
    final dial = DialState();
    final controller = DevicesController(
      dial: dial,
      accountId: 'a',
      sendSettings: (_, patch) async => true,
    );
    await controller.load();
    final pro = DialStatus.fromJson({
      'attached': true,
      'id': 'p1',
      'mac': 'aa:bb:cc:p1',
      'fw': '0.1.1',
      'hw': 'harness-pro',
      'board': 'pro',
      'settings': {
        'brightness': 70, 'character': 2, 'face': 720, 'round': false,
        'muted': false, 'quiet': false, 'straightTitle': true,
        'focusFace': true, 'scrollReversed': false, 'voiceLang': 'en',
        'uiSkin':
            'classic', // an older firmware: Pets is the only interface now
      },
    });
    report(dial, [pro]);
    await pump(tester, controller);
    await tester.tap(
      find.byKey(ValueKey('device-card-${controller.devices[0].key}')),
    );
    await tester.pumpAndSettle();
    expect(find.text('Brightness'), findsWidgets); // the settings did open
    expect(find.text('Interface'), findsNothing);
    expect(find.byType(SegmentedButton<String>), findsNothing);
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
    dial.dispose();
  });

  testWidgets(
    'selected device owns changes through reorder; Faces is a single choice; unplugged it leaves the page',
    (tester) async {
      final dial = DialState();
      final sent = <(String, Map<String, Object?>)>[];
      final controller = DevicesController(
        dial: dial,
        accountId: 'a',
        sendSettings: (id, patch) async {
          sent.add((id, patch));
          return true;
        },
      );
      await controller.load();
      report(dial, [deviceStatus('a'), deviceStatus('b')]);
      await pump(tester, controller);
      final key = controller.devices.last.key;
      await tester.tap(find.byKey(ValueKey('device-card-$key')));
      await tester.pumpAndSettle();
      report(dial, [deviceStatus('b'), deviceStatus('a')]);
      await tester.pumpAndSettle();
      final sound = find.byKey(ValueKey('devices-sound-$key'));
      await tester.ensureVisible(sound);
      await tester.tap(sound);
      await tester.pump();
      expect(sent, hasLength(1));
      expect(sent.single.$1, 'b');
      expect(sent.single.$2, {'muted': false});
      expect(tester.widget<Switch>(sound).value, isFalse);
      expect(tester.widget<Switch>(sound).onChanged, isNull);
      report(dial, [deviceStatus('b', muted: false)]);
      await tester.pumpAndSettle();
      expect(tester.widget<Switch>(sound).value, isTrue);
      final faces = find.byKey(const Key('devices-faces'));
      await tester.ensureVisible(faces);
      await tester.tap(faces);
      await tester.pumpAndSettle();
      expect(deviceFaces, hasLength(1));
      expect(find.textContaining('New faces will appear'), findsOneWidget);
      await tester.tap(find.text('Done'));
      await tester.pumpAndSettle();
      expect(
        sent,
        hasLength(1),
        reason: 'Inspecting the current face never writes',
      );
      // Unplugged, the device leaves the page: no card, no settings to change.
      report(dial, []);
      await tester.pumpAndSettle();
      expect(find.byKey(ValueKey('device-card-$key')), findsNothing);
      expect(find.byType(DeviceSettingsPanel), findsNothing);
      // Back with none connected, the page shows nothing but its header's
      // Add device (design doc, Type and language rule 7).
      expect(find.text('No devices connected'), findsNothing);
      expect(find.text('Add device'), findsOneWidget);
      expect(sent, hasLength(1));
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    },
  );

  testWidgets(
    'USB setup adds the actual device, saves Pro model, and Shop opens the product page',
    (tester) async {
      final dial = DialState();
      final storage = MemoryStore();
      final opened = <Uri>[];
      final controller = DevicesController(
        dial: dial,
        accountId: 'a',
        storage: storage,
        sendSettings: (_, _) async => true,
      );
      await pump(
        tester,
        controller,
        shop: (url) async {
          opened.add(url);
          return true;
        },
      );
      await tester.tap(find.text('Shop'));
      await tester.pumpAndSettle();
      expect(opened, [harnessDeviceShopUrl]);
      await tester.tap(find.byKey(const Key('devices-add')));
      await tester.pumpAndSettle();
      expect(find.text('Waiting for a USB connection…'), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Finish setup'),
            )
            .onPressed,
        isNull,
      );
      report(dial, [deviceStatus('new')]);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Harness').last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Harness Pro').last);
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'Office Pro');
      await tester.ensureVisible(find.text('Finish setup'));
      await tester.tap(find.text('Finish setup'));
      await tester.pumpAndSettle();
      expect(controller.devices.single.name, 'Office Pro');
      expect(controller.devices.single.model, HarnessDeviceModel.pro);
      await controller.settled;
      expect(storage.values.values.single, contains('Office Pro'));
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    },
  );

  testWidgets(
    'setup keeps the model a new device took from its board until a person picks one',
    (tester) async {
      final dial = DialState();
      final controller = DevicesController(
        dial: dial,
        accountId: 'a',
        sendSettings: (_, _) async => true,
      );
      await pump(tester, controller);
      HarnessDeviceModel shown() => tester
          .widget<AppSelectField<HarnessDeviceModel>>(
            find.byWidgetPredicate(
              (w) => w is AppSelectField<HarnessDeviceModel>,
            ),
          )
          .value;
      Future<void> tap(Finder finder) async {
        await tester.ensureVisible(finder);
        await tester.tap(finder);
        await tester.pumpAndSettle();
      }

      // A device's row in the setup dialog, not its card behind it.
      Finder row(String id) => find.descendant(
        of: find.byType(ListTile),
        matching: find.textContaining('00:11:22:33:$id'),
      );

      await tap(find.byKey(const Key('devices-add')));
      report(dial, [
        deviceStatus('max', board: 'max'),
        deviceStatus('pro', board: 'pro'),
      ]);
      await tester.pumpAndSettle();
      expect(shown(), HarnessDeviceModel.max);
      await tap(row('pro'));
      expect(shown(), HarnessDeviceModel.pro);
      await tap(row('max'));
      expect(shown(), HarnessDeviceModel.max);
      await tester.enterText(find.byType(TextField), 'Desk Max');
      await tap(find.text('Finish setup'));
      final max = controller.devices.firstWhere((d) => d.name == 'Desk Max');
      expect(max.model, HarnessDeviceModel.max);
      expect(find.textContaining('Harness Max'), findsWidgets);

      // A model the person picks stays when they pick another device.
      await tap(find.byKey(const Key('devices-add')));
      await tap(row('pro'));
      await tap(
        find.byWidgetPredicate((w) => w is AppSelectField<HarnessDeviceModel>),
      );
      await tap(find.text('Harness').last);
      await tap(row('max'));
      expect(shown(), HarnessDeviceModel.harness);
      await tap(find.text('Cancel'));

      // Editing starts at the saved model.
      await tap(find.byKey(ValueKey('device-card-${max.key}')));
      await tap(find.text('Edit details'));
      expect(shown(), HarnessDeviceModel.max);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    },
  );

  testWidgets(
    'Voice language: a person picks Deutsch and the dial is sent de',
    (tester) async {
      final dial = DialState();
      final sent = <(String, Map<String, Object?>)>[];
      final controller = DevicesController(
        dial: dial,
        accountId: 'a',
        sendSettings: (id, patch) async {
          sent.add((id, patch));
          return true;
        },
      );
      await controller.load();
      report(dial, [deviceStatus('a')]);
      await pump(tester, controller);
      final key = controller.devices.single.key;
      await tester.tap(find.byKey(ValueKey('device-card-$key')));
      await tester.pumpAndSettle();
      final field = find.byWidgetPredicate((w) => w is AppSelectField<String>);
      await tester.ensureVisible(field);
      await tester.tap(field);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Deutsch').last);
      await tester.pump();
      expect(sent, hasLength(1));
      expect(sent.single.$1, 'a');
      expect(sent.single.$2, {'voiceLang': 'de'});
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    },
  );

  testWidgets(
    'Voice language: a person picks Deutsch on a Max and the Max is sent de',
    (tester) async {
      final dial = DialState();
      final sent = <(String, Map<String, Object?>)>[];
      final controller = DevicesController(
        dial: dial,
        accountId: 'a',
        sendSettings: (id, patch) async {
          sent.add((id, patch));
          return true;
        },
      );
      await controller.load();
      report(dial, [deviceStatus('max', board: 'max', round: false)]);
      await pump(tester, controller);
      final key = controller.devices.single.key;
      await tester.tap(find.byKey(ValueKey('device-card-$key')));
      await tester.pumpAndSettle();
      final field = find.byWidgetPredicate((w) => w is AppSelectField<String>);
      await tester.ensureVisible(field);
      await tester.tap(field);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Deutsch').last);
      await tester.pump();
      expect(sent, hasLength(1));
      expect(sent.single.$1, 'max');
      expect(sent.single.$2, {'voiceLang': 'de'});
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    },
  );

  testWidgets(
    'Voice language: a dial holding de shows Deutsch when it cannot be changed',
    (tester) async {
      final dial = DialState();
      final controller = DevicesController(
        dial: dial,
        accountId: 'a',
        sendSettings: (_, _) async => true,
      );
      await controller.load();
      report(dial, [deviceStatus('a', voiceLang: 'de', updating: '0.0.102')]);
      await pump(tester, controller);
      final key = controller.devices.single.key;
      await tester.tap(find.byKey(ValueKey('device-card-$key')));
      await tester.pumpAndSettle();
      expect(find.text('Deutsch'), findsOneWidget);
      expect(find.text('de'), findsNothing);
      expect(
        find.byWidgetPredicate((w) => w is AppSelectField<String>),
        findsNothing,
      );
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    },
  );

  testWidgets(
    'Voice language: a dial holding de shows Deutsch, and its menu has no de row',
    (tester) async {
      final dial = DialState();
      final controller = DevicesController(
        dial: dial,
        accountId: 'a',
        sendSettings: (_, _) async => true,
      );
      await controller.load();
      report(dial, [deviceStatus('a', voiceLang: 'de')]);
      await pump(tester, controller);
      final key = controller.devices.single.key;
      await tester.tap(find.byKey(ValueKey('device-card-$key')));
      await tester.pumpAndSettle();
      final field = find.byWidgetPredicate((w) => w is AppSelectField<String>);
      expect(field, findsOneWidget);
      expect(find.text('Deutsch'), findsOneWidget);
      await tester.ensureVisible(field);
      await tester.tap(field);
      await tester.pumpAndSettle();
      // The menu is open, and a code it knows gets no row of its own.
      expect(find.text('Italiano'), findsOneWidget);
      expect(find.text('de'), findsNothing);
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    },
  );

  testWidgets(
    'Voice language: a dial holding a code the list lacks shows that code as its own row',
    (tester) async {
      final dial = DialState();
      final controller = DevicesController(
        dial: dial,
        accountId: 'a',
        sendSettings: (_, _) async => true,
      );
      await controller.load();
      report(dial, [deviceStatus('a', voiceLang: 'zh')]);
      await pump(tester, controller);
      final key = controller.devices.single.key;
      await tester.tap(find.byKey(ValueKey('device-card-$key')));
      await tester.pumpAndSettle();
      final field = find.byWidgetPredicate((w) => w is AppSelectField<String>);
      expect(find.text('zh'), findsOneWidget);
      await tester.ensureVisible(field);
      await tester.tap(field);
      await tester.pumpAndSettle();
      // The open menu lists the seven languages and the held code once more.
      expect(find.text('Deutsch'), findsOneWidget);
      expect(find.text('zh'), findsNWidgets(2));
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      dial.dispose();
    },
  );
}
