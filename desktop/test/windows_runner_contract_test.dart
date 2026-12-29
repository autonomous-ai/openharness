// The Windows runner's C++ cannot run on the Mac that implements it, and its
// contracts are with Dart and with the launcher (`Harness.exe`, C4), which
// read none of it. This reads the source, as `nativeIconLoaderOpens` reads
// SwarmTitlebar.swift, so a renamed constant or a source file left out of the
// build fails here first. Windows CI then compiles the runner, and
// integration_test/windows_runner_test.dart runs it.
@TestOn('vm')
library;

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String runner(String name) => File('windows/runner/$name').readAsStringSync();

void main() {
  test('every runner source is in the build', () {
    final cmake = runner('CMakeLists.txt');
    final sources = Directory('windows/runner')
        .listSync()
        .whereType<File>()
        .map((file) => file.uri.pathSegments.last)
        .where((name) => name.endsWith('.cpp'));
    for (final name in sources) {
      expect(cmake, contains('"$name"'), reason: '$name is not compiled');
    }
  });

  group('single instance', () {
    test('the launcher finds the app by a fixed window and quits it by a '
        'fixed message', () {
      final header = runner('single_instance.h');
      // Harness.exe registers the same name (pty/src/desktop/win.rs, QUIT_MESSAGE).
      expect(
        header,
        contains(
          'constexpr wchar_t kHarnessQuitMessageName[] = '
          'L"Autonomous.Harness.Quit";',
        ),
      );
      expect(
        header,
        contains(
          'static constexpr wchar_t kWindowClass[] = L"HarnessSingleInstance";',
        ),
      );
      expect(
        header,
        contains(
          'constexpr ULONG_PTR kHarnessCopyDataCommandLine = 0x48524E53;',
        ),
      );
      final source = runner('single_instance.cpp');
      expect(source, contains(r'L"Local\\Harness-"'));
      expect(source, contains('L"HARNESS_DESKTOP_INSTANCE"'));
      expect(source, contains('FindWindowExW(HWND_MESSAGE'));
      expect(
        source,
        contains('RegisterWindowMessageW(kHarnessQuitMessageName)'),
      );
      // The launcher posts it to the main window, not the single-instance one.
      final window = runner('flutter_window.cpp');
      expect(window, contains('IsHarnessQuitMessage(message)'));
    });

    test('a later launch forwards at most once and opens no window', () {
      final source = runner('single_instance.cpp');
      // A send that timed out may still be read: it is never sent again.
      expect(source, contains('ERROR_TIMEOUT ? Delivery::kUnknown'));
      final main = runner('main.cpp');
      final acquire = main.indexOf('single_instance.Acquire()');
      expect(acquire, isNonNegative);
      expect(
        main.indexOf('FlutterWindow window(project)'),
        greaterThan(acquire),
        reason: 'no window before the instance is this process',
      );
      expect(
        main.indexOf('single_instance.Listen('),
        greaterThan(main.indexOf('window.Create(')),
      );
      expect(main, contains('"--quit"'));
    });
  });

  test('links reach Dart on the channel macOS and Linux use', () {
    final links = runner('community_links.cpp');
    expect(links, contains('"harness/community_links"'));
    expect(links, contains('"ready"'));
    expect(links, contains('"open"'));
    expect(links, contains('kMaxLinkLength = 240'));
    expect(links, contains('kMaxPending = 20'));
    expect(
      runner('flutter_window.cpp'),
      contains('DeliverCommandLine(command_line)'),
    );
    final main = runner('main.cpp');
    final deliver = main.indexOf('DeliverArguments(command_line_arguments)');
    expect(deliver, isNonNegative, reason: 'a link at launch waits for ready');
    expect(
      main.indexOf('std::move(command_line_arguments)'),
      greaterThan(deliver),
    );
  });

  test('toasts post under the AUMID and open their link when clicked', () {
    final main = runner('main.cpp');
    final aumid = main.indexOf(
      'SetCurrentProcessExplicitAppUserModelID(L"Autonomous.Harness")',
    );
    expect(aumid, isNonNegative);
    expect(aumid, lessThan(main.indexOf('single_instance.Acquire()')));
    final toast = runner('notifications.cpp');
    expect(toast, contains('L"Autonomous.Harness"'));
    expect(toast, contains(r'activationType=\"protocol\"'));
    expect(toast, contains('"harness/notifications"'));
    for (final method in ['"authorize"', '"show"', '"withdraw"']) {
      expect(toast, contains(method));
    }
    final cmake = runner('CMakeLists.txt');
    expect(cmake, contains('"windowsapp.lib"'));
    expect(cmake, contains('set_source_files_properties("notifications.cpp"'));
  });

  test('only the WinRT toast source requires C++20', () {
    final cmake = runner('CMakeLists.txt');
    expect(
      cmake,
      contains('add_library(harness_notifications OBJECT "notifications.cpp")'),
    );
    expect(cmake, contains('apply_standard_settings(harness_notifications)'));
    expect(
      cmake,
      contains(
        'target_compile_features(harness_notifications PRIVATE cxx_std_20)',
      ),
    );
    expect(
      cmake,
      contains(
        'target_link_libraries(\${BINARY_NAME} PRIVATE harness_notifications '
        '"windowsapp.lib")',
      ),
    );
    final executableSources = RegExp(r'add_executable\([\s\S]*?\n\)')
        .firstMatch(cmake)!
        .group(0)!;
    expect(executableSources, isNot(contains('"notifications.cpp"')));
    expect(
      File('windows/CMakeLists.txt').readAsStringSync(),
      contains('target_compile_features(\${TARGET} PUBLIC cxx_std_17)'),
    );
  });

  // No tray to hide into (#5341): the close button quits, as a Mac's does
  // with its last window.
  test('the close button quits', () {
    final window = runner('flutter_window.cpp');
    expect(window, isNot(contains('SW_HIDE')));
    expect(window, isNot(contains('tray')));
    expect(File('windows/runner/tray.cpp').existsSync(), isFalse);
  });
  test('the clipboard and fonts answer the names Dart calls', () {
    final clipboard = runner('clipboard_image.cpp');
    for (final text in [
      '"harness/clipboard_image"',
      '"readImagePng"',
      '"writeImagePng"',
      '"readFilePaths"',
      'L"PNG"',
      'CF_DIBV5',
      'CF_HDROP',
      'GUID_ContainerFormatPng',
    ]) {
      expect(clipboard, contains(text));
    }
    final fonts = runner('fonts.cpp');
    for (final text in [
      '"harness/fonts"',
      '"listFonts"',
      'EnumFontFamiliesExW',
      'RASTER_FONTTYPE',
      '"family"',
      '"mono"',
    ]) {
      expect(fonts, contains(text));
    }
    expect(runner('CMakeLists.txt'), contains('"windowscodecs.lib"'));
  });

  // #5553: the window tells the devices each lock and unlock
  // (lib/devices/devices_lock.dart), from the session's own notifications.
  test(
    'the session lock tells Dart each lock and unlock, and the state now',
    () {
      final cmake = runner('CMakeLists.txt');
      expect(cmake, contains('"session_lock.cpp"'));
      expect(cmake, contains('"wtsapi32.lib"'));
      final lock = runner('session_lock.cpp');
      for (final text in [
        '"harness/session_lock"',
        '"state"',
        '"locked"',
        '"unlocked"',
        'WTSRegisterSessionNotification(',
        'NOTIFY_FOR_THIS_SESSION',
        'WTSUnRegisterSessionNotification(',
        'WM_WTSSESSION_CHANGE',
        'WTS_SESSION_LOCK',
        'WTS_SESSION_UNLOCK',
        'WTSQuerySessionInformationW(',
        'WTSSessionInfoEx',
        'WTSFreeMemory(',
      ]) {
        expect(lock, contains(text), reason: text);
      }
      final window = runner('flutter_window.cpp');
      expect(window, contains('std::make_unique<HarnessSessionLock>('));
      expect(window, contains('session_lock_->HandleMessage(message, wparam)'));
    },
  );

  // WTSRegisterSessionNotification fails (RPC_S_INVALID_BINDING) when the app
  // starts before Remote Desktop Services is ready, as an app restored at
  // sign-in can: nothing would be heard, and nothing would say so.
  test('a refused registration is retried every 5 s for a minute, and until '
      'it holds the state says it is not heard', () {
    final lock = runner('session_lock.cpp');
    for (final text in [
      'constexpr UINT_PTR kRegisterTimer = 0x4854;',
      'constexpr UINT kRegisterRetryMs = 5000;',
      'constexpr int kRegisterRetries = 12;',
      '::SetTimer(window_, kRegisterTimer, kRegisterRetryMs, nullptr)',
      'message == WM_TIMER',
      '::KillTimer(window_, timer_)',
      '"not_heard"',
    ]) {
      expect(lock, contains(text), reason: text);
    }
    expect(
      'kRegisterRetries'.allMatches(lock).length,
      greaterThan(1),
      reason: 'the bound is kept, not only declared',
    );
    // Its own timer: the window's others are RequestQuit's and the fonts'.
    for (final other in ['flutter_window.cpp', 'fonts.cpp']) {
      expect(runner(other), isNot(contains('0x4854')), reason: other);
    }
  });

  // Dart asked `state` once, at start, and heard `not_heard`: without the
  // state sent when a retry holds, nothing would be posted until the next
  // lock or unlock (devices_lock_test.dart posts what comes).
  test('a registration that holds on a retry sends the state now', () {
    final lock = runner('session_lock.cpp');
    expect(lock, contains('if (registered_ && retries_ > 0)'));
    expect(
      lock,
      contains(
        'channel_->InvokeMethod(*locked ? "locked" : "unlocked", '
        'nullptr)',
      ),
    );
    expect(
      'SessionLocked()'.allMatches(lock).length,
      greaterThan(2),
      reason: 'declared, read for `state`, and read for the late registration',
    );
  });

  // Microsoft documents WTSINFOEX_LEVEL1_W.SessionFlags as
  // WTS_SESSIONSTATE_LOCK 0x0, WTS_SESSIONSTATE_UNLOCK 0x1 and
  // WTS_SESSIONSTATE_UNKNOWN 0xFFFFFFFF. Read the other way round, a Pro's
  // glass goes dark at every unlock. The reading is one header-only function
  // that integration_test/windows_runner_native tests against those values on
  // Windows CI; this keeps its shape and its test in the build.
  test('the session flags are read as Microsoft documents them, an unknown '
      'one never guessed', () {
    final lock = runner('session_lock.cpp');
    expect(lock, contains('#include "session_lock_flags.h"'));
    expect(lock, contains('SessionLockedFromFlags('));
    expect(lock, isNot(contains('SessionFlags ==')));
    // Not known: `state` answers null, and Dart posts nothing at start.
    expect(lock, contains('flutter::EncodableValue()'));
    final flags = runner('session_lock_flags.h');
    for (final shape in [
      r'case WTS_SESSIONSTATE_LOCK:\s+return true;',
      r'case WTS_SESSIONSTATE_UNLOCK:\s+return false;',
      r'default:\s+return std::nullopt;',
    ]) {
      expect(flags, matches(RegExp(shape)), reason: shape);
    }
    expect('return true;'.allMatches(flags), hasLength(1));
    final native = File('integration_test/windows_runner_native/CMakeLists.txt')
        .readAsStringSync();
    expect(native, contains('session_lock_flags_test.cpp'));
    expect(native, contains('add_test(NAME session-lock-flags'));
  });

  // #6414: a web page that has the keyboard hands Harness its keys first, on
  // the channel macOS and Linux answer. WebView2 tells only its host a page's
  // keys before the page, so the plugin and the runner meet on registered
  // window messages, by name: a name that differs leaves every key the page's.
  test('a page\'s keyboard answers the names Dart calls, and the plugin and '
      'the runner name the same messages', () {
    final cmake = runner('CMakeLists.txt');
    expect(cmake, contains('"page_keyboard.cpp"'));
    expect(cmake, contains('"comctl32.lib"'));
    final keyboard = runner('page_keyboard.cpp');
    for (final text in [
      '"harness/page_keyboard"',
      '"pageKeys"',
      '"ahead"',
      '"prefixes"',
      '"focusPage"',
      '"releasePage"',
      '"pageKeyboard"',
      '"pageKey"',
      '"stroke"',
      '"repeat"',
      '"pageReleased"',
      '#include "page_keys.h"',
      'SetWindowSubclass(',
      'RemoveWindowSubclass(',
      'WM_KILLFOCUS',
    ]) {
      expect(keyboard, contains(text), reason: text);
    }
    // Every virtual key page_keys.h names by number is windows.h's.
    final keys = runner('page_keys.h');
    final names = RegExp(r'\b(k\w+) = 0x').allMatches(keys).map((m) => m[1]!);
    expect(names, isNotEmpty);
    for (final name in names) {
      expect(keyboard, contains('vk::$name =='), reason: name);
    }
    final window = runner('flutter_window.cpp');
    expect(window, contains('std::make_unique<HarnessPageKeyboard>('));
    expect(window, contains('page_keyboard_->HandleMessage('));
    expect(window, contains('page_keyboard_->OnActivate('));

    String plugin(String name) =>
        File('third_party/webview_win_floating/windows/$name')
            .readAsStringSync();
    final webview = plugin('my_webview.cpp');
    final registrar = plugin('webview_win_floating_plugin.cpp');
    for (final name in ['HarnessPageKey', 'HarnessPageFocused']) {
      expect(keyboard, contains('L"$name"'), reason: name);
      expect(webview, contains('L"$name"'), reason: name);
    }
    expect(keyboard, contains('L"HarnessFocusPage"'));
    expect(registrar, contains('L"HarnessFocusPage"'));
    expect(webview, contains('add_AcceleratorKeyPressed('));
    expect(webview, contains('add_GotFocus('));
    expect(webview, contains('COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC'));
    expect(registrar, contains('RegisterTopLevelWindowProcDelegate('));
  });
}
