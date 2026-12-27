import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import '../core/runtime_platform.dart';
import '../logging/app_log.dart';

/// Flutter's own `Clipboard` (package:flutter/services.dart) only ever exposes `text/plain` — see
/// `widgets/terminal_panel.dart`'s `_paste()`. Reading a real IMAGE off the clipboard (a
/// screenshot, "Copy Image" from a browser, ...) needs a native round trip instead: NSPasteboard on
/// macOS (`macos/Runner/MainFlutterWindow.swift`), the GTK clipboard on Linux
/// (`linux/runner/my_application.cc`), the Win32 clipboard on Windows
/// (`windows/runner/clipboard_image.cpp`). All three answer over the same channel name and
/// methods, so this wrapper is the one place call sites need to know about.
class NativeClipboard {
  NativeClipboard._();

  static const MethodChannel _channel = MethodChannel(
    'harness/clipboard_image',
  );

  /// Whether this OS's runner answers `harness/clipboard_image`.
  @visibleForTesting
  static bool runnerAnswers(String operatingSystem) =>
      const {'macos', 'linux', 'windows'}.contains(operatingSystem);

  static bool get _hasRunner => runnerAnswers(RuntimePlatform.operatingSystem);

  /// The code of a read given up on: the app that owns the clipboard did not supply what it copied in time.
  static const timedOut = 'CLIPBOARD_TIMED_OUT';

  /// The code of a picture the Mac runner could not read or convert.
  static const readFailed = 'CLIPBOARD_READ_FAILED';

  /// Whether the clipboard says it holds text; macOS only. It never waits for the text.
  static Future<bool> hasText() async {
    try {
      return await _channel.invokeMethod<bool>('hasText') ?? false;
    } catch (_) {
      return false;
    }
  }

  /// The clipboard's text, or null when it holds none; macOS only. Throws [timedOut].
  static Future<String?> readText() =>
      _logTimeout('text', () => _channel.invokeMethod<String>('readText'));

  static var _fieldReads = 0;
  static final _forPane = Object();

  /// Whether a paste into a text field is being read on a Mac, where the clipboard's owner may be late. The field takes
  /// keys meanwhile, so Enter would send its text without the paste: what sends on Enter asks this first (#6256).
  static bool get reading => _fieldReads > 0;

  /// Runs a terminal pane's [read], which [reading] leaves out: a pane holds what comes after its paste itself.
  static Future<T> forPane<T>(Future<T> Function() read) =>
      runZoned(read, zoneValues: {_forPane: true});

  static Future<T?> _logTimeout<T>(
    String what,
    Future<T?> Function() read,
  ) async {
    final field =
        defaultTargetPlatform == TargetPlatform.macOS &&
        Zone.current[_forPane] == null;
    if (field) _fieldReads++;
    try {
      return await read();
    } on PlatformException catch (error) {
      if (error.code == timedOut) {
        appLog.warn('clipboard', 'gave up on reading $what: its owner is late');
      }
      rethrow;
    } finally {
      if (field) _fieldReads--;
    }
  }

  /// The Mac runner takes a single snapshot. A String wins over a picture,
  /// PNG bytes mean a picture, and null means neither.
  static Future<Object?> readTerminalPaste() => _logTimeout(
    'paste',
    () => _channel.invokeMethod<Object>('readImagePng', true),
  );

  /// Reads the system clipboard for an image, returned as PNG bytes.
  ///
  /// Returns `null` on any platform without a native handler for this channel (a browser) or when the
  /// clipboard genuinely holds no image, so call sites can use one check to fall through to
  /// today's text-paste behavior either way. Throws [timedOut] and [readFailed].
  static Future<Uint8List?> readImagePng() async {
    if (!_hasRunner) return null;
    Uint8List? bytes;
    try {
      bytes = await _logTimeout(
        'picture',
        () => _channel.invokeMethod<Uint8List>('readImagePng'),
      );
    } on PlatformException catch (error) {
      if (error.code == timedOut || error.code == readFailed) rethrow;
      bytes = null;
    } catch (_) {
      bytes = null;
    }
    if ((bytes == null || bytes.isEmpty) && RuntimePlatform.isWsl) {
      return readWindowsImagePng();
    }
    return bytes;
  }

  /// The files the clipboard holds, as paths in the order they were copied —
  /// what a file manager's Copy puts there (Finder, Nautilus, Dolphin).
  ///
  /// Empty when it holds none, and on a runner that does not answer: a browser,
  /// or an app built before `readFilePaths` existed. Throws [timedOut].
  static Future<List<String>> readFilePaths() async {
    if (!_hasRunner) return const [];
    try {
      return await _logTimeout(
            'files',
            () => _channel.invokeListMethod<String>('readFilePaths'),
          ) ??
          const [];
    } on PlatformException catch (error) {
      if (error.code == timedOut) rethrow;
      return const [];
    } catch (_) {
      return const [];
    }
  }

  /// Under WSL, the WINDOWS clipboard's image as PNG, read through
  /// `powershell.exe` (WSL interop). WSLg mirrors a Windows screenshot into
  /// the Linux clipboard as BMP only, when it mirrors it at all
  /// (microsoft/wslg#833, #236), so the GTK read above can come back empty
  /// with a picture plainly on the Windows clipboard (openharness#107).
  /// Null when there is no image, no interop, or it takes over five seconds.
  @visibleForTesting
  static Future<Uint8List?> Function() readWindowsImagePng =
      _readWindowsImagePng;

  static Future<Uint8List?> _readWindowsImagePng() async {
    const script =
        r'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;'
        r'$i=[System.Windows.Forms.Clipboard]::GetImage();'
        r'if($i -eq $null){exit 1};'
        r'$m=New-Object System.IO.MemoryStream;'
        r'$i.Save($m,[System.Drawing.Imaging.ImageFormat]::Png);'
        r'[Convert]::ToBase64String($m.ToArray())';
    try {
      final result = await Process.run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-Command',
        script,
      ]).timeout(const Duration(seconds: 5));
      if (result.exitCode != 0) return null;
      final encoded = (result.stdout as String).trim();
      if (encoded.isEmpty) return null;
      return base64Decode(encoded);
    } catch (_) {
      return null;
    }
  }

  /// Writes `pngBytes` onto the system clipboard, replacing whatever was there — the LOCAL half
  /// of native image drag-drop (see `_dropImage` in `widgets/pane_grid.dart`): when the pane's
  /// machine is this same computer, the app puts the bytes on ITS OWN clipboard directly instead
  /// of sending them over the terminal wire, then forwards a Ctrl+V so the engine reads them
  /// exactly as it already does for an ordinary local clipboard paste.
  ///
  /// Returns `false` on any platform without a native handler for this channel, or when the
  /// native side could not decode/write the bytes — callers should treat that as "could not do
  /// the local shortcut" rather than surfacing a crash.
  static Future<bool> writeImagePng(Uint8List pngBytes) async {
    if (!_hasRunner) return false;
    try {
      final wrote = await _channel.invokeMethod<bool>(
        'writeImagePng',
        pngBytes,
      );
      return wrote ?? false;
    } on MissingPluginException {
      return false;
    } catch (_) {
      return false;
    }
  }
}
