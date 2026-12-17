/// The phone app is Tim where a person reads its name (#5407, PR 3): the home screen and the app switcher (iOS's
/// display name, Android's label, the app's title), the app's own lines (Exit Tim?), the lines that name the desktop
/// app a person opens on a computer (Download and install Tim, Tim menu → Add Phone), and its icon on both platforms.
/// The product, its servers, the CLI, one agent session and the bundle and package ids stay Harness.
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/app_shell.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/phone/exit_app.dart';
import 'package:harness_mobile/phone/welcome/onboarding_copy.dart';
import 'package:harness_mobile/phone/welcome/scan_to_connect.dart';
import 'package:harness_mobile/state/app_state.dart';

String _read(String path) => File(path).readAsStringSync();

/// A PNG's width, height and colour type, from its IHDR (the first chunk).
({int width, int height, int colourType}) _png(String path) {
  final bytes = File(path).readAsBytesSync();
  int word(int at) =>
      (bytes[at] << 24) |
      (bytes[at + 1] << 16) |
      (bytes[at + 2] << 8) |
      bytes[at + 3];
  return (width: word(16), height: word(20), colourType: bytes[25]);
}

void main() {
  testWidgets("the app's title is Tim", (tester) async {
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
    );
    addTearDown(app.dispose);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWith((_) => app)],
        child: HarnessApp(
          authenticatedScreen: (_) => const SizedBox.shrink(),
          signedOutScreen: (_) => const SizedBox.shrink(),
          bootScreen: (_) => const SizedBox.shrink(),
        ),
      ),
    );
    await tester.pump();
    expect(tester.widget<MaterialApp>(find.byType(MaterialApp)).title, 'Tim');
  });

  testWidgets('Back on the home tab asks Exit Tim?', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () => confirmExitApp(context),
            child: const Text('back'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('back'));
    await tester.pumpAndSettle();
    expect(find.text('Exit Tim?'), findsOneWidget);
    expect(find.textContaining('Harness?'), findsNothing);
  });

  test('the lines that name the desktop app say Tim', () {
    expect(OnboardingCopy.installStep, 'Download and install Tim');
    expect(kAddPhoneWhere, 'Tim menu → Add Phone');
  });

  test('iOS and Android name the app Tim; the bundle and package ids stay', () {
    final plist = _read('ios/Runner/Info.plist');
    expect(
      plist,
      contains('<key>CFBundleDisplayName</key>\n\t<string>Tim</string>'),
    );
    expect(plist, contains('<key>CFBundleName</key>\n\t<string>Tim</string>'));
    expect(plist, contains('Tim sees only the photos you pick.'));
    final manifest = _read('android/app/src/main/AndroidManifest.xml');
    expect(manifest, contains('android:label="Tim"'));
    expect(
      _read('android/app/build.gradle.kts'),
      contains('applicationId = "ai.autonomous.harness.android"'),
    );
  });

  test("iOS's icons are opaque and each its slot's size", () {
    const set = 'ios/Runner/Assets.xcassets/AppIcon.appiconset';
    final slots = (jsonDecode(_read('$set/Contents.json'))['images'] as List)
        .cast<Map<String, dynamic>>();
    expect(slots, isNotEmpty);
    for (final slot in slots) {
      final name = slot['filename'] as String;
      final png = _png('$set/$name');
      final points = double.parse((slot['size'] as String).split('x').first);
      final want =
          (points * int.parse((slot['scale'] as String).replaceAll('x', '')))
              .round();
      expect((png.width, png.height), (want, want), reason: name);
      // No alpha: App Store Connect refuses an icon that has one (colour type 2 is RGB).
      expect(png.colourType, 2, reason: name);
    }
  });

  test('Android has an adaptive icon with a monochrome layer, and a small notification icon', () {
    const res = 'android/app/src/main/res';
    final adaptive = _read('$res/mipmap-anydpi-v26/ic_launcher.xml');
    expect(
      adaptive,
      contains(
        '<background android:drawable="@drawable/ic_launcher_background"/>',
      ),
    );
    expect(
      adaptive,
      contains(
        '<foreground android:drawable="@drawable/ic_launcher_foreground"/>',
      ),
    );
    expect(
      adaptive,
      contains(
        '<monochrome android:drawable="@drawable/ic_launcher_monochrome"/>',
      ),
    );
    // The frame's grey gradient behind the navy tile (#5611); the themed icon is the T alone.
    final background = _read('$res/drawable/ic_launcher_background.xml');
    expect(background, contains('android:startColor="#FFDCDCDC"'));
    expect(background, contains('android:endColor="#FFBDBDBD"'));
    expect(
      _read('$res/drawable/ic_launcher_foreground.xml'),
      contains('#FF14223C'),
    );
    expect(
      _read('$res/drawable/ic_launcher_monochrome.xml'),
      isNot(contains('#14223C')),
    );
    expect(_read('$res/drawable/ic_stat_tim.xml'), contains('#FFFFFFFF'));
    // The status bar draws the small icon as a silhouette: the white T, never the navy launcher tile.
    expect(
      _read('lib/notify/system_notices.dart'),
      contains("AndroidInitializationSettings('@drawable/ic_stat_tim')"),
    );
    for (final (density, size) in [
      ('mdpi', 48),
      ('hdpi', 72),
      ('xhdpi', 96),
      ('xxhdpi', 144),
      ('xxxhdpi', 192),
    ]) {
      final png = _png('$res/mipmap-$density/ic_launcher.png');
      expect((png.width, png.height), (size, size), reason: density);
    }
  });
}
