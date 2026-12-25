import 'dart:async';

import 'package:flutter/material.dart';

import '../phone/phone_sheet.dart';
import '../shared/theme/app_theme.dart';
import '../shared/theme/app_type.dart';
import 'account_lines.dart';
import 'account_sign_in.dart';
import 'accounts_models.dart';

/// Starts [signIn] in a sheet over the page and disposes it as the sheet goes: nothing of one is left behind it. True
/// once signed in. [accountName]: an account there already; null for one being added.
///
/// The Desktop's sign-in panel (`settings/sections/accounts/sign_in_panel.dart`) at the phone's sizes. A tap on the
/// veil, a drag down and Back are Cancel.
Future<bool> showSignInSheet(
  BuildContext context, {
  required AccountSignIn signIn,
  required String machineName,
  String? accountName,
}) async {
  final route = phoneSheetRoute<bool>(
    context,
    builder: (_) => SafeArea(
      child: SignInSheet(
        signIn: signIn,
        machineName: machineName,
        accountName: accountName,
      ),
    ),
  );
  return await Navigator.of(context, rootNavigator: true).push(route) == true;
}

/// What [failure] of a sign-in of [engine] on [machineName] says: the Desktop panel's lines, and [AccountSignIn]'s own
/// for a page this phone refused. [otherwise]: for a code it knows no line for, where no sign-in was under way to end.
String signInFailureLine(
  String failure, {
  required String engine,
  required String machineName,
  String? accountName,
  String? otherwise,
}) {
  final name = AccountEngine.of(engine)?.label ?? engine;
  return switch (failure) {
    _removed => kAccountRemoved,
    _alreadyAdded => kAccountAlreadyAdded,
    'NOT_ANSWERING' => switch (accountName) {
      final account? => notAnsweringLine(account),
      null => kNotAnswering,
    },
    'SHELL_NOT_READ' => shellUnreadLine(machineName),
    'ENGINE_UNAVAILABLE' => "$name isn't installed on $machineName.",
    'ENGINE_LAUNCH_REFUSED' => "Harness can't start $name on $machineName.",
    'SIGN_IN_BUSY' => 'Too many sign-ins. Wait a minute.',
    'UNAVAILABLE' => computerOfflineLine(machineName),
    // An older Harness there knows no account to sign in.
    'INVALID_REQUEST' ||
    'UNSUPPORTED' ||
    'UNKNOWN_TYPE' ||
    'E2EE_REQUIRED' => updateLine(machineName),
    // The page is one a newer Harness may open: this phone is the one behind.
    'PAGE_NEWER' => 'Update Harness on this phone.',
    kNotCaught =>
      "Couldn't sign in to $name from this phone. Sign in on $machineName.",
    // The engine's own line, and a refused page's.
    final line when line.contains(' ') => line,
    _ => otherwise ?? 'The sign-in ended on $machineName.',
  };
}

/// An account that is gone, which can't be signed in to again.
const _removed = 'ACCOUNT_NOT_FOUND';

/// A login another added account has: the new folder was taken away there (#5899), so there is none to sign in to again.
const _alreadyAdded = 'ALREADY_ADDED';

/// The failures a second try from this sheet ends in again: an account that is gone or taken away as already added, a phone behind the computer, which
/// updating closes the app, and Codex's System default, which only the computer can sign in. Every other one may pass
/// once the line is back, time has gone by, or the computer was set right meanwhile.
const _final = {_removed, _alreadyAdded, 'PAGE_NEWER', kNotCaught};

/// What [showSignInSheet] shows, one step at a time.
class SignInSheet extends StatefulWidget {
  const SignInSheet({
    super.key,
    required this.signIn,
    required this.machineName,
    this.accountName,
  });

  final AccountSignIn signIn;
  final String machineName;
  final String? accountName;

  @override
  State<SignInSheet> createState() => _SignInSheetState();
}

class _SignInSheetState extends State<SignInSheet> {
  /// The sheet is on its way out: what the sign-in does meanwhile pops nothing, which would be the page under it.
  bool _left = false;

  AccountSignIn get _signIn => widget.signIn;

  @override
  void initState() {
    super.initState();
    _signIn.addListener(_changed);
    unawaited(_signIn.start());
  }

  @override
  void dispose() {
    _signIn
      ..removeListener(_changed)
      ..dispose();
    super.dispose();
  }

  void _changed() {
    if (_signIn.step == SignInStep.done) return _close(signedIn: true);
    setState(() {});
  }

  /// Cancel, Close, and done.
  void _close({bool signedIn = false}) {
    if (_left) return;
    _leaving();
    Navigator.of(context).pop(signedIn);
  }

  /// However it leaves, also by the veil, a drag or Back: the computer is told at once, not after the sheet's slide.
  /// One it is finishing goes on there, and the account's row shows what came of it.
  void _leaving() {
    if (_left) return;
    _left = true;
    if (_signIn.step != SignInStep.finishing) unawaited(_signIn.cancel());
  }

  String get _title => switch (widget.accountName) {
    final name? => 'Sign in to $name · ${widget.machineName}',
    null =>
      'Add ${AccountEngine.of(_signIn.engine)?.label ?? _signIn.engine} account'
          ' · ${widget.machineName}',
  };

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final step = _signIn.step;
    final status = switch (step) {
      SignInStep.opening => 'Opening the sign-in page…',
      SignInStep.finishing => 'Finishing…',
      SignInStep.done || SignInStep.failed => '',
      _ => 'Waiting for ${widget.machineName}…',
    };
    return PopScope(
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) _leaving();
      },
      child: Padding(
        // Above the keyboard, where the code is pasted.
        padding: EdgeInsets.only(
          bottom: MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(16, 18, 16, 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    // Never cut short: the name in it says whose sign-in this is.
                    Text(
                      _title,
                      style: AppType.heading(color: AppPalette.textPrimary),
                    ),
                    ..._body(step),
                  ],
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (status.isNotEmpty)
                    Semantics(
                      liveRegion: true,
                      child: Text(
                        status,
                        style: AppType.caption(color: AppPalette.textSecondary),
                      ),
                    ),
                  _Buttons(alignment: WrapAlignment.end, [
                    TextButton(
                      onPressed: _close,
                      child: Text(switch (step) {
                        SignInStep.finishing ||
                        SignInStep.done ||
                        SignInStep.failed => 'Close',
                        _ => 'Cancel',
                      }),
                    ),
                    if (step == SignInStep.failed &&
                        !_final.contains(_signIn.failure))
                      FilledButton(
                        onPressed: () => unawaited(_signIn.start()),
                        child: const Text(kTryAgain),
                      ),
                  ]),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _body(SignInStep step) {
    final body = AppType.body(color: AppPalette.textPrimary);
    final error = AppType.body(color: Theme.of(context).colorScheme.error);
    const gap = SizedBox(height: 16);
    final note = _signIn.note;
    final copyLink = OutlinedButton(
      onPressed: () => unawaited(_signIn.copyLink()),
      child: Text(
        _copyLabel('Copy link', switch (note) {
          SignInNote.copied => true,
          SignInNote.notCopied => false,
          _ => null,
        }),
      ),
    );
    final notOpened = [
      if (note == SignInNote.notOpened) ...[
        gap,
        Semantics(
          liveRegion: true,
          child: Text(
            _signIn.offersLink
                ? 'Could not open the browser. Copy the link.'
                : 'Could not open the browser.',
            style: error,
          ),
        ),
      ],
    ];
    return switch (step) {
      SignInStep.browser => [
        gap,
        Text('Sign in with your browser', style: body),
        const SizedBox(height: 4),
        Text(switch (widget.accountName) {
          final name? => useAccountLine(name),
          null => 'Use the account you want to add.',
        }, style: AppType.body(color: AppPalette.textSecondary)),
        ...notOpened,
        gap,
        _Buttons([
          OutlinedButton(
            onPressed: () => unawaited(_signIn.openPage()),
            child: const Text('Open again'),
          ),
          if (_signIn.offersLink) copyLink,
        ]),
      ],
      SignInStep.code => [
        gap,
        _CodeField(
          label: 'Paste the code from the page',
          send: _signIn.submitCode,
        ),
        ...notOpened,
        gap,
        // The way back to the page once the in-app browser is closed.
        _Buttons([
          OutlinedButton(
            onPressed: () => unawaited(_signIn.openPage()),
            child: const Text('Open page'),
          ),
          if (_signIn.offersLink) copyLink,
        ]),
      ],
      SignInStep.device => [
        gap,
        Text('Open the page and enter this code', style: body),
        gap,
        // Let go as soon as it is cancelled, while the sheet still slides away.
        if (_signIn.userCode case final code?)
          _OneTimeCode(code, copy: _signIn.copy),
        ...notOpened,
        gap,
        _Buttons([
          FilledButton(
            onPressed: () => unawaited(_signIn.openPage()),
            child: const Text('Open page'),
          ),
          if (_signIn.offersLink) copyLink,
        ]),
      ],
      SignInStep.failed => [
        gap,
        Semantics(
          liveRegion: true,
          child: Text(
            signInFailureLine(
              _signIn.failure!,
              engine: _signIn.engine,
              machineName: widget.machineName,
              accountName: widget.accountName,
            ),
            style: error,
          ),
        ),
      ],
      _ => const [],
    };
  }
}

/// What a copy button says: whether the last press [copied], null before one.
String _copyLabel(String label, bool? copied) => switch (copied) {
  null => label,
  true => 'Copied',
  false => 'Couldn’t copy. Try again',
};

/// A step's own buttons, side by side while they fit: at a large text size they wrap.
class _Buttons extends StatelessWidget {
  const _Buttons(this.buttons, {this.alignment = WrapAlignment.start});

  final List<Widget> buttons;
  final WrapAlignment alignment;

  @override
  Widget build(BuildContext context) =>
      Wrap(alignment: alignment, spacing: 8, runSpacing: 8, children: buttons);
}

/// Where the code from Claude's page goes: ready to paste in, and Done sends it.
class _CodeField extends StatefulWidget {
  const _CodeField({required this.label, required this.send});

  final String label;
  final Future<void> Function(String code) send;

  @override
  State<_CodeField> createState() => _CodeFieldState();
}

class _CodeFieldState extends State<_CodeField> {
  final _text = TextEditingController();
  final _focus = FocusNode(debugLabel: 'Sign-in code');

  @override
  void initState() {
    super.initState();
    // Not `autofocus`, which leaves focus on the button that was pressed to come here.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _focus.requestFocus();
    });
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      ExcludeSemantics(
        child: Text(
          widget.label,
          style: AppType.body(color: AppPalette.textPrimary),
        ),
      ),
      const SizedBox(height: 8),
      Semantics(
        label: widget.label,
        child: TextField(
          controller: _text,
          focusNode: _focus,
          // The code is the page's to the letter: nothing the keyboard would change in it.
          autocorrect: false,
          enableSuggestions: false,
          smartDashesType: SmartDashesType.disabled,
          smartQuotesType: SmartQuotesType.disabled,
          textInputAction: TextInputAction.done,
          // In place of the default, which lets the focus go: an empty field stays ready.
          onEditingComplete: () => unawaited(widget.send(_text.text)),
        ),
      ),
    ],
  );
}

/// The code to enter on Codex's page, large enough to read from across a desk.
class _OneTimeCode extends StatefulWidget {
  const _OneTimeCode(this.code, {required this.copy});

  final String code;
  final Future<void> Function(String text) copy;

  @override
  State<_OneTimeCode> createState() => _OneTimeCodeState();
}

class _OneTimeCodeState extends State<_OneTimeCode> {
  bool? _copied;

  Future<void> _copy() async {
    var copied = true;
    try {
      await widget.copy(widget.code);
    } catch (_) {
      copied = false;
    }
    if (mounted) setState(() => _copied = copied);
  }

  @override
  Widget build(BuildContext context) => Wrap(
    crossAxisAlignment: WrapCrossAlignment.center,
    spacing: 16,
    runSpacing: 8,
    children: [
      Semantics(
        // Letter by letter, so that it is not read as a word.
        label: widget.code
            .split('-')
            .map((group) => group.split('').join(' '))
            .join(', '),
        excludeSemantics: true,
        // On one line, smaller where it does not fit: a code broken in two reads as two.
        child: FittedBox(
          fit: BoxFit.scaleDown,
          child: Text(
            widget.code,
            maxLines: 1,
            softWrap: false,
            style: AppType.display(
              color: AppPalette.textPrimary,
              fontWeight: FontWeight.w700,
              letterSpacing: 3,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ),
      ),
      OutlinedButton(
        onPressed: () => unawaited(_copy()),
        child: Text(_copyLabel('Copy', _copied)),
      ),
    ],
  );
}
