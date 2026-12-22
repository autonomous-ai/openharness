import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import '../core/open_in_browser.dart';
import '../logging/app_log.dart';
import '../logging/redact.dart';
import 'redirect_catcher.dart';
import 'sign_in_page.dart';

/// One `engine_sign_in` to the machine, 40 s at most: what it answered, `{error, detail}` when it refused, and
/// `{error: 'UNAVAILABLE'}` when no answer came.
typedef SignInAsk = Future<Map<String, dynamic>> Function(
  Map<String, dynamic> payload,
);

/// [browser]: the page is open, and comes back by itself. [code]: Claude's page shows a code to paste here. [device]:
/// Codex's page takes the code shown here.
enum SignInStep { opening, browser, code, device, finishing, done, failed }

/// What came of the last press, or of opening the page.
enum SignInNote { notOpened, copied, notCopied }

final _oneTimeCode = RegExp(r'^[A-Z0-9]{3,8}-[A-Z0-9]{3,8}$');

/// An account signed in on one of the person's computers, from the Desktop they sit at (#5661): the phone's way
/// (mobile `chat/engine_sign_in.dart`). The machine runs the engine's own login (CLI `lib/engineSignIn.ts`) and answers
/// its page. This opens it, and hands back what the page returned here, or the code it showed.
///
/// The page, its redirect, a code and the `state` are in no log and no error. They are let go when the sign-in ends.
class AccountSignIn extends ChangeNotifier {
  /// [here]: the machine is this computer. [ask]: one request to it. [onOver]: told once, when nobody is at it any more
  /// and it has ended, also one that was left finishing; without it, that one is looked at no more. The rest: a test's own.
  AccountSignIn({
    required this.engine,
    required this.accountId,
    required this.here,
    required this.ask,
    this.open = openInBrowser,
    this.listen = RedirectCatcher.listen,
    this.copy = _toClipboard,
    this.onOver,
  });

  /// `claude` or `codex`.
  final String engine;
  final String accountId;
  final bool here;
  final SignInAsk ask;
  final Future<bool> Function(Uri page) open;
  final Future<RedirectCatcher?> Function(Uri page) listen;
  final Future<void> Function(String text) copy;
  final VoidCallback? onOver;

  /// Between two looks at how it goes: on this computer, and by a one-time code, nothing else says that it is done.
  static const lookEvery = Duration(seconds: 2);

  /// How long the machine has to answer its page, and to take what it is sent.
  static const opensWithin = Duration(seconds: 60);
  static const takesWithin = Duration(minutes: 2);

  /// How long the person has, as on the machine.
  static const lasts = Duration(minutes: 15);

  /// No answer came, which says nothing of the sign-in: the line dropped, or the machine's service is starting again.
  static const _unanswered = {'UNAVAILABLE', 'SERVICE_UNAVAILABLE'};

  SignInStep _step = SignInStep.opening;
  SignInStep get step => _step;

  String? _userCode;

  /// The one-time code to enter on Codex's page.
  String? get userCode => _userCode;

  String? _failure;

  /// The failure's code, or the engine's own line.
  String? get failure => _failure;

  SignInNote? _note;
  SignInNote? get note => _note;

  bool _linkAsked = false;

  /// Whether [copyLink] has a place in this step: with the page open, and later where the person asked for the link or
  /// no browser opened.
  bool get offersLink => switch (_step) {
    SignInStep.browser => true,
    SignInStep.code ||
    SignInStep.device => _linkAsked || _note == SignInNote.notOpened,
    _ => false,
  };

  bool _running = false, _disposed = false, _toldOver = false, _left = false;
  late bool _followed = onOver != null;
  String _id = '';

  /// The page this step opens, and for Claude Code the one that ends on a code.
  Uri? _page, _codePage;
  RedirectCatcher? _catcher;

  /// The redirect or the code, in each request until one is answered.
  Map<String, dynamic> _sending = const {};

  /// The last request's number: an earlier one's answer comes too late.
  int _asked = 0;
  Timer? _look, _within, _end;

  /// Whether the machine has answered at all.
  bool _heard = false;

  /// Starts the sign-in; after a failure, a new one. One that is under way goes on.
  Future<void> start() async {
    if (_running || _disposed || _step == SignInStep.done) return;
    await _begin();
  }

  /// [device]: Codex's by its one-time code, for which the machine ends the sign-in before it.
  Future<void> _begin({bool device = false, bool linkAsked = false}) async {
    unawaited(_stop());
    _running = true;
    _left = false;
    _id = _newId();
    _heard = false;
    _failure = null;
    _note = null;
    _linkAsked = linkAsked;
    _end = Timer(lasts, () => _giveUp('SIGN_IN_EXPIRED'));
    _within = Timer(
      opensWithin,
      () => _giveUp(_heard ? 'SIGN_IN_EXPIRED' : 'UNAVAILABLE'),
    );
    _go(SignInStep.opening);
    // The one request that starts a login: any other says the id alone, so that one for a sign-in that is gone, as
    // after the machine's service restarted, signs no account out with nobody at its page.
    await _request({'start': true, if (device) 'device': true}, device: device);
  }

  Future<void> _request(
    Map<String, dynamic> more, {
    required bool device,
  }) async {
    _look?.cancel();
    final asked = ++_asked;
    Map<String, dynamic> answer;
    try {
      // Never an engine: an older Harness reads that alone, and would sign System default out.
      answer = await ask({'operationId': _id, 'account': accountId, ...more});
    } catch (_) {
      answer = const {'error': 'UNAVAILABLE'};
    }
    if (asked != _asked) return;
    _look = Timer(
      lookEvery,
      () => unawaited(_request(_sending, device: device)),
    );
    final error = answer['error'];
    if (_unanswered.contains(error)) return;
    _heard = true;
    if (_sending.isNotEmpty) {
      _sending = const {};
      _within?.cancel();
    }
    if (error != null) {
      final detail = answer['detail'];
      // The engine's own refusal is said as it is. The others' lines say `this computer`, which is another one here.
      return _fail(
        '$error',
        line: error == 'SIGN_IN_FAILED' && detail is String && detail.isNotEmpty
            ? detail
            : null,
      );
    }
    switch (answer['state']) {
      case 'done':
        unawaited(_stop());
        _go(SignInStep.done);
      // Ended there, not from here: the account was signed out or removed meanwhile.
      case 'cancelled':
        _fail('SIGN_IN_EXPIRED');
      case 'checking' when _step != SignInStep.finishing:
        _within?.cancel();
        unawaited(_closePort());
        _go(SignInStep.finishing);
      case 'page' when _page == null:
        await _show(answer, device: device);
    }
  }

  /// Opens the page the machine answered, where its redirect is caught; else takes the way that needs none.
  Future<void> _show(
    Map<String, dynamic> answer, {
    required bool device,
  }) async {
    if (device) {
      final (:page, :refused) = devicePageOf(answer['url']);
      if (refused != null) return _refuse(refused);
      final code = answer['userCode'];
      if (code is! String || !_oneTimeCode.hasMatch(code)) {
        return _refuse(SignInRefusal.form);
      }
      _within?.cancel();
      _page = page;
      _userCode = code;
      return _go(SignInStep.device);
    }
    final (:page, :codePage, :refused) = signInPagesOf(
      engine,
      url: answer['url'],
      codeUrl: answer['codeUrl'],
    );
    if (refused != null) return _refuse(refused);
    _within?.cancel();
    _page = page;
    _codePage = codePage;
    final bool returns;
    if (here) {
      // The login itself waits on the page's port, and an older Claude Code has the code's page alone.
      returns = page != codePage;
    } else {
      // Before the page opens: a browser signed in already returns at once.
      final id = _id;
      final catcher = await listen(page!);
      if (id != _id || !_running || _step != SignInStep.opening) {
        await catcher?.close();
        return;
      }
      _catcher = catcher;
      unawaited(
        catcher?.caught.then((redirect) {
          if (identical(catcher, _catcher)) _send({'callback': redirect});
        }),
      );
      returns = catcher != null;
    }
    if (returns) {
      _go(SignInStep.browser);
      // Codex's login opens it itself on macOS and Windows: in this browser only when it runs here.
      if (!here || answer['opened'] != true) await openPage();
    } else if (engine == 'codex') {
      await _begin(device: true);
    } else {
      _go(SignInStep.code);
      await openPage();
    }
  }

  /// Opens the page of this step, again as often as asked.
  Future<void> openPage() async {
    final page = switch (_step) {
      SignInStep.browser || SignInStep.device => _page,
      SignInStep.code => _codePage,
      _ => null,
    };
    if (page == null) return;
    final id = _id;
    var opened = false;
    try {
      opened = await open(page);
    } catch (_) {
      // Its words may hold the page.
    }
    _say(opened ? null : SignInNote.notOpened, id);
  }

  /// The link, to open elsewhere. What comes back there can't be caught here, so the sign-in goes on by a code: Claude's
  /// page shows one to paste here, and Codex starts again by its one-time code, whose link is then here to copy.
  Future<void> copyLink() async {
    if (!_running) return;
    if (_step == SignInStep.browser && engine == 'codex') {
      return _begin(device: true, linkAsked: true);
    }
    if (!offersLink) return;
    final page = _step == SignInStep.device ? _page : _codePage;
    if (page == null) return;
    _linkAsked = true;
    if (_step == SignInStep.browser) _go(SignInStep.code);
    final id = _id;
    try {
      await copy(page.toString());
      _say(SignInNote.copied, id);
    } catch (_) {
      _say(SignInNote.notCopied, id);
    }
  }

  /// The code Claude's page showed.
  Future<void> submitCode(String code) async {
    // No code has a space: one pasted in two lines is one code.
    final whole = code.replaceAll(RegExp(r'\s'), '');
    if (_step != SignInStep.code || !_running || whole.isEmpty) return;
    await _send({'code': whole});
  }

  /// Sends what the page gave until an answer comes: the machine hands it to the login once, however often it arrives.
  Future<void> _send(Map<String, dynamic> given) async {
    unawaited(_closePort());
    _sending = given;
    _within?.cancel();
    _within = Timer(takesWithin, () => _giveUp('UNAVAILABLE'));
    _go(SignInStep.finishing);
    await _request(given, device: false);
  }

  /// Ends it, also one that failed, as the person leaves it: the port here at once, and the machine is told once, its
  /// answer not waited for. It then takes away an account that was being added, which it keeps for another try until
  /// then. One that is away ends the login itself at its 15 minutes.
  Future<void> cancel() async {
    if (_left || !_running && _step != SignInStep.failed) return;
    _left = true;
    _tellCancelled(left: true);
    await _stop();
  }

  void _tellCancelled({bool left = false}) => unawaited(
    Future.sync(
      () => ask({
        'operationId': _id,
        'account': accountId,
        'cancel': true,
        if (left) 'left': true,
      }),
    ).then((_) {}, onError: (_) {}),
  );

  /// A failure found on this side: the login there waits for nobody, but for one left finishing, which goes on there.
  void _giveUp(String code, {String? line}) {
    if (!_disposed) _tellCancelled();
    _fail(code, line: line);
  }

  /// The machine's page is not one to open. The machine took it, so where a newer Harness may too, this one is behind.
  void _refuse(SignInRefusal reason) {
    appLog.info('sign-in', '$engine · page refused · ${reason.name}');
    _giveUp(
      'PAGE_REFUSED',
      line: reason.mayBeNewer
          ? 'Update Harness on this computer, then try again.'
          : 'That sign-in page isn\'t ${engine == 'codex' ? 'Codex' : 'Claude'}\'s. Try again.',
    );
  }

  void _fail(String code, {String? line}) {
    unawaited(_stop());
    _failure = line ?? code;
    appLog.info('sign-in', '$engine · ${logToken(code)}');
    _go(SignInStep.failed);
  }

  /// Nothing is left of this one: no port, no timer, no answer waited for, and none of its secrets.
  Future<void> _stop() {
    _running = false;
    _asked++;
    _look?.cancel();
    _within?.cancel();
    _end?.cancel();
    _page = _codePage = null;
    _userCode = null;
    _sending = const {};
    if (_disposed) _tellOver();
    return _closePort();
  }

  void _tellOver() {
    if (_toldOver) return;
    _toldOver = true;
    onOver?.call();
  }

  Future<void> _closePort() async {
    final catcher = _catcher;
    _catcher = null;
    await catcher?.close();
  }

  void _go(SignInStep step) {
    _step = step;
    _note = null;
    appLog.debug('sign-in', '$engine · ${step.name}');
    if (!_disposed) notifyListeners();
  }

  void _say(SignInNote? note, String id) {
    if (id != _id || !_running) return;
    _note = note;
    notifyListeners();
  }

  /// Leaving the screen cancels it, but for one the machine is finishing: that one goes on there, and is looked at for
  /// the time it has left. What the page gave goes with each look until it is first answered, 2 minutes at most: caught
  /// with the line down, it has not reached the machine yet (#5943).
  @override
  void dispose() {
    _disposed = true;
    if (_step != SignInStep.finishing) {
      unawaited(cancel());
      _tellOver();
    } else if (!_followed) {
      unawaited(_stop());
    }
    super.dispose();
  }

  /// Looks no more at one that was, or will be, left finishing: its computer went, or its person signed out of Harness.
  void letGo() {
    _followed = false;
    if (_disposed && _running) unawaited(_stop());
  }

  /// Whether nobody is at it any more.
  bool get isLeft => _disposed;

  static String _newId() {
    final random = Random.secure();
    return 'desktop-${[for (var i = 0; i < 16; i++) random.nextInt(256).toRadixString(16).padLeft(2, '0')].join()}';
  }

  static Future<void> _toClipboard(String text) =>
      Clipboard.setData(ClipboardData(text: text));
}
