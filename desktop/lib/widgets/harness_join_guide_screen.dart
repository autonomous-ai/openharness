import 'package:harness/shared/theme/app_icons.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../shared/theme/app_type.dart';
import '../shared/widgets/command_row.dart';
import '../state/app_state.dart';
import '../state/machine_reach.dart';
import '../theme/app_theme.dart';

/// A tile's large card while its computer can't be reached, saying why
/// ([reach]); its words are [reachCard]'s.
///
/// The selected agent remains pending in [MachineState] and is attached
/// automatically after the node reports online again.
class HarnessJoinGuideScreen extends StatefulWidget {
  final AppNotifier notifier;
  final MachineState machineState;
  final MachineReach reach;

  /// Null when the tab knows no name for it: the card then names none.
  final String? agentName;

  const HarnessJoinGuideScreen({
    super.key,
    required this.notifier,
    required this.machineState,
    required this.reach,
    required this.agentName,
  });

  @override
  State<HarnessJoinGuideScreen> createState() => _HarnessJoinGuideScreenState();
}

class _HarnessJoinGuideScreenState extends State<HarnessJoinGuideScreen> {
  String? _copiedCommand;

  Future<void> _copy(String command) async {
    await Clipboard.setData(ClipboardData(text: command));
    if (!mounted) return;
    setState(() => _copiedCommand = command);
    Future<void>.delayed(const Duration(milliseconds: 1400), () {
      if (mounted && _copiedCommand == command) {
        setState(() => _copiedCommand = null);
      }
    });
  }

  String? _subtitle(String computer) {
    final name = widget.agentName;
    if (widget.reach != MachineReach.harnessNotRunningHere) return name;
    return name == null ? computer : '$computer · $name';
  }

  @override
  Widget build(BuildContext context) {
    final computer = widget.machineState.machine.displayName;
    final words = reachCard(widget.reach, computer);
    final content = Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 460),
        child: Container(
          margin: const EdgeInsets.all(24),
          padding: const EdgeInsets.all(24),
          decoration: BoxDecoration(
            color: AppColors.surface,
            border: Border.all(color: AppColors.borderStrong),
            borderRadius: BorderRadius.circular(8),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(AppIcons.unlink, color: AppColors.warning, size: 28),
              const SizedBox(height: 14),
              Text(
                words.heading,
                style: AppType.heading(color: AppColors.text),
              ),
              // Its agent's name alone under a heading that names the computer
              // or this one; none when the tab knows no name.
              if (_subtitle(computer) case final subtitle?) ...[
                const SizedBox(height: 8),
                Text(
                  subtitle,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: AppColors.mutedStrong),
                ),
              ],
              if (words.detail case final detail?) ...[
                const SizedBox(height: 14),
                Text(
                  detail,
                  style: TextStyle(color: AppColors.textSoft, height: 1.45),
                ),
              ],
              if (words.command) ...[
                const SizedBox(height: 18),
                if (widget.reach == MachineReach.computerOffline) ...[
                  Text(
                    'To start Harness there:',
                    style: TextStyle(color: AppColors.mutedStrong),
                  ),
                  const SizedBox(height: 8),
                ],
                CommandRow(
                  key: const Key('harness-start-command'),
                  command: 'harness start',
                  copied: _copiedCommand == 'harness start',
                  onCopy: () => _copy('harness start'),
                ),
              ],
              const SizedBox(height: 16),
              Row(
                children: [
                  const SizedBox(
                    width: 13,
                    height: 13,
                    child: CircularProgressIndicator(strokeWidth: 1.5),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      words.status,
                      style: TextStyle(color: AppColors.mutedStrong),
                    ),
                  ),
                  if (words.retry)
                    TextButton(
                      key: const Key('offline-retry-now'),
                      onPressed: () => widget.notifier.retryOfflineMachine(
                        widget.machineState.machine.machineId,
                      ),
                      child: const Text('Retry now'),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
    // The compact tab bar can expose this card near its size breakpoint.
    // Keep its instructions and Retry reachable when text needs more height.
    return LayoutBuilder(
      builder: (context, constraints) => SingleChildScrollView(
        child: ConstrainedBox(
          constraints: BoxConstraints(
            minHeight: constraints.maxHeight.isFinite
                ? constraints.maxHeight
                : 0,
          ),
          child: content,
        ),
      ),
    );
  }
}
