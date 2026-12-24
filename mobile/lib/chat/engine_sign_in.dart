import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/accounts/account_lines.dart';
import 'package:harness_mobile/accounts/account_sign_in.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';
import 'package:harness_mobile/accounts/sign_in_sheet.dart';
import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_look.dart';

/// [agentId]'s engines on [machineId] read again until they say signed in, then the harness waiting on its engine's
/// first-run screens started again, past them.
Future<void> startAfterSignIn(
  AppNotifier notifier,
  String machineId,
  String agentId,
) async {
  // Read until the machine says so: a probe already under way when the login ended answers from before it, and Chat UI
  // kept saying Signing in over a signed-in engine.
  for (var attempt = 0; attempt < 3; attempt++) {
    await notifier.probeEngines(machineId, force: true);
    final agent = notifier
        .stateOf(machineId)
        ?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    if (agent == null || !notifier.engineSignedOut(machineId, agent)) break;
  }
  await notifier.restartAgent(machineId, agentId);
}

/// What Chat UI shows in place of the conversation while the agent's engine is signed out: one line, and Sign in in
/// the middle (Pixel, 2026-11-26: a harness started signed out waits on its engine's first-run screens, which a chat
/// cannot show). The composer and the model chip are off meanwhile (`phone/terminal_page.dart`). With [setup], the
/// engine is signed in and the harness still waits on its first-run screens: Continue instead.
///
/// Sign in signs System default in on the sheet every account's sign-in uses ([showSignInSheet]), with its checks: the
/// computer runs the engine's login, and the page opens on this phone.
class EngineSignInPanel extends StatefulWidget {
  const EngineSignInPanel({
    super.key,
    required this.notifier,
    required this.machineId,
    required this.agentId,
    required this.engine,
    required this.engineName,
    required this.machineName,
    this.folder,
    this.setup = false,
    this.checking = false,
  });

  final AppNotifier notifier;
  final String machineId;
  final String agentId;

  /// `claude` or `codex`.
  final String engine;

  /// The harness's folder, which the computer trusts once signed in where Harness made it (MSI, 2026-11-26: on a
  /// computer the engine never ran on, its start could not, and the harness stopped at "Is this a project you trust?").
  final String? folder;

  /// The machine is still saying whether the engine is signed in: no button, so neither Sign in nor Continue is pressed
  /// on a guess.
  final bool checking;

  /// `Claude Code`, `Codex`.
  final String engineName;
  final String machineName;
  final bool setup;

  @override
  State<EngineSignInPanel> createState() => _EngineSignInPanelState();
}

class _EngineSignInPanelState extends State<EngineSignInPanel> {
  /// The sheet is open, or the setup is being finished: the button says so and takes no tap.
  bool _busy = false;

  /// Why Continue did not finish the setup.
  String? _error;

  /// Signs System default in on the sheet. The harness starts again once it is done, also for a sheet closed while the
  /// computer was finishing; the button is back as the sheet goes, so a sign-in that never tells its end (its computer
  /// left, or the person signed out) holds nothing here.
  Future<void> _signIn() async {
    final notifier = widget.notifier;
    final machineId = widget.machineId, agentId = widget.agentId;
    Future<void>? started;
    // Once for this sign-in, whichever of the sheet and the end of the sign-in says it first.
    Future<void> start() =>
        started ??= startAfterSignIn(notifier, machineId, agentId);
    late final AccountSignIn signIn;
    signIn = notifier.accounts.signIn(
      machineId,
      AccountEngine.of(widget.engine) ?? AccountEngine.claude,
      null,
      folder: widget.folder,
      onOver: () {
        if (signIn.step == SignInStep.done) unawaited(start());
      },
    );
    setState(() {
      _busy = true;
      _error = null;
    });
    final signedIn = await showSignInSheet(
      context,
      signIn: signIn,
      machineName: widget.machineName,
      accountName: kSystemDefault,
    );
    if (signedIn) await start();
    if (mounted) setState(() => _busy = false);
  }

  /// The engine is signed in already and the harness still waits on its first-run screens (signed in elsewhere, or the
  /// app gone before it started the harness again): the computer records them done, and the harness starts again.
  Future<void> _finishSetup() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final answer = await widget.notifier.accounts.askSignIn(widget.machineId, {
      'engine': widget.engine,
      'folder': ?widget.folder,
      'firstRun': true,
    });
    final refused = answer['error'];
    if (refused == null) {
      await startAfterSignIn(widget.notifier, widget.machineId, widget.agentId);
    }
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = refused == null ? null : _refusedLine('$refused', answer);
    });
  }

  /// Why the setup did not finish. The engine's own refusal is said as it is, as on the sheet; the computer's other
  /// lines say `this computer`, which reads as the phone here.
  String _refusedLine(String refused, Map<String, dynamic> answer) {
    final detail = answer['detail'];
    if (refused == 'SIGN_IN_FAILED' && detail is String && detail.isNotEmpty) {
      return detail;
    }
    return signInFailureLine(
      refused,
      engine: widget.engine,
      machineName: widget.machineName,
      otherwise:
          "Couldn't finish the setup on ${widget.machineName}. Try again.",
    );
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final error = _error;
    return AppLook(
      child: ColoredBox(
        color: AppPalette.windowBg,
        child: Center(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpace.xl),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  LucideIcons.logIn,
                  size: 28,
                  color: AppPalette.textSecondary,
                ),
                const SizedBox(height: AppSpace.m),
                Text(
                  widget.checking && !_busy
                      ? 'Checking ${widget.engineName} on ${widget.machineName}…'
                      : widget.setup
                      ? '${widget.engineName} needs to finish its setup on ${widget.machineName}.'
                      : '${widget.engineName} isn\'t signed in on ${widget.machineName}.',
                  textAlign: TextAlign.center,
                  style: AppType.body(color: AppPalette.textPrimary),
                ),
                if (!widget.checking || _busy) ...[
                  const SizedBox(height: AppSpace.l),
                  FilledButton(
                    onPressed: _busy
                        ? null
                        : () => unawaited(
                            widget.setup ? _finishSetup() : _signIn(),
                          ),
                    child: Text(switch ((_busy, widget.setup)) {
                      (true, true) => 'Starting…',
                      (true, false) => 'Signing in…',
                      (false, true) => 'Continue',
                      (false, false) => 'Sign in',
                    }),
                  ),
                  if (error != null) ...[
                    const SizedBox(height: AppSpace.m),
                    Text(
                      error,
                      textAlign: TextAlign.center,
                      style: AppType.caption(color: AppPalette.dangerFill),
                    ),
                  ],
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
