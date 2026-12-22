import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import 'package:harness_mobile/accounts/redirect_catcher.dart';
import 'package:harness_mobile/state/app_state.dart';

/// Opens [page] in the in-app browser; false when it can't.
Future<bool> openInAppPage(Uri page) =>
    launchUrl(page, mode: LaunchMode.inAppBrowserView).catchError((_) => false);

/// Closes the in-app browser; a failure is swallowed.
Future<void> closeInAppPage() => closeInAppWebView().catchError((_) {});

/// A page a program in a harness's pane opened while this phone was the one typing there — Claude Code's
/// `/login`, `gh auth login` — opened here instead of on the computer (cli core/terminals/browser.ts).
///
/// The address is also put on the clipboard: it can be sent to somebody else to sign in for the person.
///
/// A sign-in that returns to the program at `http://localhost:PORT/callback` would land on this phone's own
/// localhost. So the phone waits there itself ([RedirectCatcher]), closes the browser and hands the redirect to the
/// computer (`browser_callback`), which gives it to the program still waiting on that port. Any page or app on this
/// phone can call that port meanwhile, so only the redirect with the page's own `state` is taken, and a page that
/// names none is not waited for: the program prints its own address to finish by hand.
class BrowserHandoff {
  BrowserHandoff(
    this.notifier, {
    required this.say,
    this._open = openInAppPage,
    this._closeBrowser = closeInAppPage,
  });

  final AppNotifier notifier;

  /// A line for the person, in a snack bar.
  final void Function(String text) say;

  final Future<bool> Function(Uri page) _open;
  final Future<void> Function() _closeBrowser;

  /// The last page's redirect, while it is waited for.
  RedirectCatcher? _catcher;
  Timer? _giveUp;

  /// The last page's wait being set up, which the next waits for: on the same port it would find it taken.
  Future<RedirectCatcher?> _listening = Future.value();

  /// How long a sign-in may take before the phone stops listening for its redirect.
  static const listenFor = Duration(minutes: 10);

  /// Opens [url] here and catches its redirect to this phone's own localhost. The redirect goes to the program that opened
  /// the page (`browser_callback`), or, given [deliver], there: an engine's sign-in from Chat UI (`chat/engine_sign_in.dart`),
  /// which says itself how it went.
  Future<void> open(
    String machineId,
    String url, {
    Future<void> Function(String caught)? deliver,
  }) async {
    final page = Uri.tryParse(url);
    if (page == null || !(page.scheme == 'https' || page.scheme == 'http')) {
      return;
    }
    unawaited(Clipboard.setData(ClipboardData(text: url)).catchError((_) {}));
    // Before the page opens, or its redirect could come to a port nobody waits on.
    final catcher = await _listen(page);
    if (catcher != null) {
      unawaited(
        catcher.caught.then(
          (caught) => _caught(catcher, machineId, caught, deliver),
        ),
      );
    }
    if (!await _open(page)) {
      say(
        'Could not open the browser. The address is copied: open it in a browser.',
      );
      await _stop(catcher);
      return;
    }
    say('Sign-in opened on this phone. The address is copied too.');
  }

  /// Waits where [page] returns, in place of the page before it. Null when it is not waited for: it returns elsewhere,
  /// names no `state`, or its port is taken on this phone.
  Future<RedirectCatcher?> _listen(Uri page) {
    final listening = _listening.then((_) async {
      await _stop(_catcher);
      final catcher = _catcher = await RedirectCatcher.listen(page);
      if (catcher != null) {
        _giveUp = Timer(listenFor, () => unawaited(_stop(catcher)));
      }
      return catcher;
    });
    _listening = listening.catchError((_) => null);
    return listening;
  }

  /// [catcher] caught its page's redirect: the browser closes, and the redirect goes to the computer.
  Future<void> _caught(
    RedirectCatcher catcher,
    String machineId,
    String caught,
    Future<void> Function(String caught)? deliver,
  ) async {
    // Another page took its place in the browser meanwhile, or the phone stopped waiting for it.
    if (catcher != _catcher) return;
    await _stop(catcher);
    unawaited(_closeBrowser());
    if (deliver != null) {
      await deliver(caught);
      return;
    }
    // The line to the computer is often down while the browser covered the app: try until it is back.
    final deadline = DateTime.now().add(const Duration(minutes: 2));
    while (DateTime.now().isBefore(deadline)) {
      final reply = await notifier.browserCallback(machineId, caught);
      debugPrint(
        'browser: the computer answered ${reply['ok'] == true ? 'ok' : reply['error'] ?? reply['status']}',
      );
      if (reply['error'] == 'UNAVAILABLE') {
        await Future<void>.delayed(const Duration(seconds: 2));
        continue;
      }
      say(
        reply['ok'] == true
            ? 'Signed in on the computer.'
            : 'The computer did not accept the sign-in. Try again.',
      );
      return;
    }
    say('The computer could not be reached. Try signing in again.');
  }

  /// Stops waiting for [catcher]'s redirect, unless another page's took its place.
  Future<void> _stop(RedirectCatcher? catcher) async {
    if (catcher == null || catcher != _catcher) return;
    _catcher = null;
    _giveUp?.cancel();
    _giveUp = null;
    await catcher.close();
  }

  Future<void> dispose() => _listening.then((_) => _stop(_catcher));
}
