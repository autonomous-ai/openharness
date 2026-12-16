import 'package:flutter/material.dart';

import '../core/other_copies.dart';
import '../logging/app_log.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../widgets/desktop_chrome.dart';
import '../widgets/window_chrome.dart';

/// Tim steps back while a Harness.app from before the rename is open
/// (#5407): the window holds one line and a button that asks Harness to quit.
///
/// Open when Tim starts, [child] is not built until it has quit: the app
/// state is first read inside it, so nothing checks or restarts the daemon or
/// writes the tabs. Opened while Tim runs, [child] is kept but hidden and out
/// of focus and input, and the daemon's supervision holds
/// (LocalCliDiscovery.spawnHeld); once Harness has quit, both come back.
class LegacyAppGate extends StatefulWidget {
  const LegacyAppGate({super.key, required this.copies, required this.child});

  /// Null off macOS and under test: [child] at once.
  final OtherCopies? copies;
  final Widget child;

  @override
  State<LegacyAppGate> createState() => _LegacyAppGateState();
}

class _LegacyAppGateState extends State<LegacyAppGate> {
  bool get _open => widget.copies?.legacyOpen ?? false;

  /// Whether [LegacyAppGate.child] has been built: not while a Harness open
  /// at launch is still open.
  late bool _built = !_open;
  bool _asking = false;

  @override
  void initState() {
    super.initState();
    widget.copies?.addListener(_heard);
  }

  @override
  void dispose() {
    widget.copies?.removeListener(_heard);
    super.dispose();
  }

  void _heard() => setState(() => _built = _built || !_open);

  Future<void> _quit() async {
    setState(() => _asking = true);
    try {
      await widget.copies!.quitLegacy();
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
    if (widget.copies == null) return widget.child;
    final open = _open;
    if (!_built) return _notice(context);
    return Stack(
      fit: StackFit.expand,
      children: [
        // Always this slot, so the workspace keeps its state underneath.
        Offstage(
          offstage: open,
          child: ExcludeFocus(
            excluding: open,
            child: TickerMode(enabled: !open, child: widget.child),
          ),
        ),
        if (open) _notice(context),
      ],
    );
  }

  Widget _notice(BuildContext context) {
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
