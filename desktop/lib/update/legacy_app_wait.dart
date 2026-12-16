import 'dart:async';

import 'package:flutter/material.dart';

import '../logging/app_log.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../widgets/desktop_chrome.dart';
import '../widgets/window_chrome.dart';
import 'install_move.dart';

/// Builds [child] only once the Harness.app open when Tim started has quit
/// (#5407). The app state is first read inside [child], so until then
/// nothing checks or restarts the daemon or writes the tabs: Harness still
/// owns them. Meanwhile the window holds one line and a button that asks
/// Harness to quit.
class LegacyAppGate extends StatefulWidget {
  const LegacyAppGate({super.key, required this.legacy, required this.child});

  /// Null when no Harness was open: [child] at once.
  final LegacyAppOpen? legacy;
  final Widget child;

  @override
  State<LegacyAppGate> createState() => _LegacyAppGateState();
}

class _LegacyAppGateState extends State<LegacyAppGate> {
  late bool _waiting = widget.legacy != null;
  bool _asking = false;

  @override
  void initState() {
    super.initState();
    unawaited(
      widget.legacy?.gone.then((_) {
        if (mounted) setState(() => _waiting = false);
      }),
    );
  }

  Future<void> _quit() async {
    setState(() => _asking = true);
    try {
      await widget.legacy!.quit();
    } catch (error) {
      appLog.warn(
        'update',
        'asking Harness to quit failed: ${error.runtimeType}',
      );
    } finally {
      // Harness may ask the person first and be told no: asking again stays
      // possible.
      if (mounted) setState(() => _asking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_waiting) return widget.child;
    grid.AppTheme.watch(context);
    return FullWindowScreen(
      child: DesktopChrome(
        child: Scaffold(
          backgroundColor: grid.AppPalette.windowBg,
          body: Center(
            child: Padding(
              padding: const EdgeInsets.all(DesktopChrome.panelPadding),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    'Quit Harness to finish moving to Tim.',
                    textAlign: TextAlign.center,
                    style: DesktopChrome.text(),
                  ),
                  const SizedBox(height: DesktopChrome.groupGap),
                  FilledButton(
                    key: const Key('legacy-app-quit'),
                    onPressed: _asking ? null : _quit,
                    child: const Text('Quit Harness'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
