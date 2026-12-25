import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../accounts/account_lines.dart';
import '../../../accounts/account_sign_in.dart';
import '../../../shared/theme/app_theme.dart' as grid;
import '../../../shared/widgets/app_dialog.dart';
import '../../../state/machine_reach.dart' show computerOfflineLine;
import '../../../state/swarm_navigation.dart' show externalEngineName;
import '../../../widgets/desktop_chrome.dart';
import '../../../widgets/desktop_prompt_surface.dart';

/// Signs an account in on [machineName], this computer or another (#5661). True once it is signed in. It starts
/// [signIn] and disposes it: nothing of one is left behind the panel. [accountName]: an account there already.
///
/// A click outside does nothing: the person comes back from the browser by one.
Future<bool> showSignInPanel(
  BuildContext context, {
  required AccountSignIn signIn,
  required String machineName,
  String? accountName,
}) async =>
    await showAppDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (_) => SignInPanel(
        signIn: signIn,
        machineName: machineName,
        accountName: accountName,
      ),
    ) ==
    true;

/// What [showSignInPanel] shows, one step at a time.
class SignInPanel extends StatefulWidget {
  const SignInPanel({
    super.key,
    required this.signIn,
    required this.machineName,
    this.accountName,
  });

  final AccountSignIn signIn;
  final String machineName;
  final String? accountName;

  @override
  State<SignInPanel> createState() => _SignInPanelState();
}

class _SignInPanelState extends State<SignInPanel> {
  bool _left = false;

  AccountSignIn get _signIn => widget.signIn;
  String get _engine => externalEngineName(_signIn.engine);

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
    if (_signIn.step == SignInStep.done) return _leave(signedIn: true);
    setState(() {});
  }

  /// Cancel and Escape. One the machine is finishing goes on there, and the account's row shows what came of it.
  void _leave({bool signedIn = false}) {
    if (_left) return;
    _left = true;
    if (_signIn.step != SignInStep.finishing) unawaited(_signIn.cancel());
    Navigator.pop(context, signedIn);
  }

  String get _title => switch (widget.accountName) {
    final name? => 'Sign in to $name · ${widget.machineName}',
    null => 'Add $_engine account · ${widget.machineName}',
  };

  static const _removed = 'ACCOUNT_NOT_FOUND', _alreadyAdded = 'ALREADY_ADDED';

  String _failureLine(String failure) => switch (failure) {
    _removed => kAccountRemoved,
    _alreadyAdded => kAccountAlreadyAdded,
    'NOT_ANSWERING' => switch (widget.accountName) {
      final name? => notAnsweringLine(name),
      null => kNotAnswering,
    },
    'SHELL_NOT_READ' => shellUnreadLine(
      _signIn.here ? null : widget.machineName,
    ),
    'ENGINE_UNAVAILABLE' =>
      '$_engine isn\'t installed on ${widget.machineName}.',
    'ENGINE_LAUNCH_REFUSED' =>
      'Harness can\'t start $_engine on ${widget.machineName}.',
    'SIGN_IN_BUSY' => 'Too many sign-ins. Wait a minute.',
    'UNAVAILABLE' => computerOfflineLine(widget.machineName),
    // An older Harness there knows no account to sign in.
    'INVALID_REQUEST' ||
    'UNSUPPORTED' ||
    'UNKNOWN_TYPE' ||
    'E2EE_REQUIRED' => 'Update Harness on ${widget.machineName}.',
    // The engine's own line.
    final line when line.contains(' ') => line,
    _ => 'The sign-in ended on ${widget.machineName}.',
  };

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final step = _signIn.step;
    return CallbackShortcuts(
      bindings: {const SingleActivator(LogicalKeyboardKey.escape): _leave},
      // Its own scope: focus falls back here when a step takes its focused control away, so Escape is still heard.
      child: FocusScope(
        autofocus: true,
        child: DesktopPromptSurface(
          body: DesktopPromptScrollBody(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                DesktopDialogHeader(title: _title, padding: EdgeInsets.zero),
                ..._body(step),
              ],
            ),
          ),
          actions: [
            Row(
              spacing: DesktopChrome.controlGap,
              children: [
                Expanded(
                  child: Semantics(
                    liveRegion: true,
                    child: Text(
                      switch (step) {
                        SignInStep.opening => 'Opening the sign-in page…',
                        SignInStep.finishing => 'Finishing…',
                        SignInStep.done || SignInStep.failed => '',
                        _ => 'Waiting for ${widget.machineName}…',
                      },
                      style: DesktopChrome.text(
                        size: 13,
                        color: DesktopChrome.muted,
                      ),
                    ),
                  ),
                ),
                TextButton(
                  onPressed: _leave,
                  child: Text(switch (step) {
                    SignInStep.finishing ||
                    SignInStep.done ||
                    SignInStep.failed => 'Close',
                    _ => 'Cancel',
                  }),
                ),
                // One that was removed can't be signed in to again, nor one taken away as already added.
                if (step == SignInStep.failed &&
                    _signIn.failure != _removed &&
                    _signIn.failure != _alreadyAdded)
                  FilledButton(
                    onPressed: () => unawaited(_signIn.start()),
                    child: const Text('Try again'),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _body(SignInStep step) {
    final body = DesktopChrome.text(size: 13);
    final error = DesktopChrome.text(
      size: 13,
      color: Theme.of(context).colorScheme.error,
    );
    const gap = SizedBox(height: DesktopChrome.groupGap);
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
            'Could not open the browser. Copy the link.',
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
        }, style: body.copyWith(color: DesktopChrome.muted)),
        ...notOpened,
        gap,
        _Buttons([
          OutlinedButton(
            onPressed: () => unawaited(_signIn.openPage()),
            child: const Text('Open again'),
          ),
          copyLink,
        ]),
      ],
      SignInStep.code => [
        gap,
        _CodeField(
          label: 'Paste the code from the page',
          send: _signIn.submitCode,
        ),
        ...notOpened,
        if (_signIn.offersLink) ...[
          gap,
          _Buttons([copyLink]),
        ],
      ],
      SignInStep.device => [
        gap,
        Text('Open the page and enter this code', style: body),
        gap,
        _OneTimeCode(_signIn.userCode!),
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
          child: Text(_failureLine(_signIn.failure!), style: error),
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

/// A step's own buttons, side by side while they fit.
class _Buttons extends StatelessWidget {
  const _Buttons(this.buttons);

  final List<Widget> buttons;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: DesktopChrome.controlGap,
    runSpacing: DesktopChrome.controlGap,
    children: buttons,
  );
}

/// Where the code from Claude's page goes: ready to paste in, and Enter sends it.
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
        child: Text(widget.label, style: DesktopChrome.text(size: 13)),
      ),
      const SizedBox(height: 8),
      Semantics(
        label: widget.label,
        child: TextField(
          controller: _text,
          focusNode: _focus,
          autocorrect: false,
          enableSuggestions: false,
          style: DesktopChrome.text(size: 13),
          // In place of the default, which lets the focus go: an empty field stays ready.
          onEditingComplete: () => unawaited(widget.send(_text.text)),
        ),
      ),
    ],
  );
}

/// The code to enter on Codex's page, large enough to read across a desk.
class _OneTimeCode extends StatefulWidget {
  const _OneTimeCode(this.code);

  final String code;

  @override
  State<_OneTimeCode> createState() => _OneTimeCodeState();
}

class _OneTimeCodeState extends State<_OneTimeCode> {
  bool? _copied;

  Future<void> _copy() async {
    var copied = true;
    try {
      await Clipboard.setData(ClipboardData(text: widget.code));
    } catch (_) {
      copied = false;
    }
    if (mounted) setState(() => _copied = copied);
  }

  @override
  Widget build(BuildContext context) => Wrap(
    crossAxisAlignment: WrapCrossAlignment.center,
    spacing: DesktopChrome.groupGap,
    runSpacing: DesktopChrome.controlGap,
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
            style: grid.AppType.display(
              color: DesktopChrome.foreground,
              fontWeight: FontWeight.w700,
              letterSpacing: 3,
              fontFeatures: const [FontFeature.tabularFigures()],
            ).copyWith(fontSize: 36),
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
