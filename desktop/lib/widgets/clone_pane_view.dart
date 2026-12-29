import 'package:flutter/material.dart';

import '../shared/theme/app_theme.dart' as grid;
import '../state/clone_pane.dart';
import '../theme/app_theme.dart';

/// The body of a tile whose repository is still cloning (#5664): what the
/// clone is doing, its numbers, and the one way out its phase allows. The
/// tile's header (name, machine, ×) is the grid's, as for any tile.
class ClonePaneView extends StatelessWidget {
  const ClonePaneView({
    super.key,
    required this.repository,
    required this.engineLabel,
    this.progress,
    this.failure,
    this.supportsCancel = true,
    this.onCancel,
    this.onRetry,
    this.onChooseFolder,
  });

  /// `owner/name`.
  final String repository;
  final String engineLabel;

  /// The machine's last answer; null before the first, which reads as
  /// connecting.
  final CloneProgress? progress;

  /// The failure's line: the tile then offers Retry and Choose folder.
  final String? failure;

  /// False for a machine whose CLI predates the clone requests: it shows the
  /// clone with no numbers and no Cancel.
  final bool supportsCancel;
  final VoidCallback? onCancel, onRetry, onChooseFolder;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final failure = this.failure;
    final phase = progress?.phase ?? ClonePhase.connecting;
    final detail = failure != null || !supportsCancel || progress == null
        ? null
        : cloneDetail(progress!);
    final Widget? motion = failure != null
        ? null
        : switch (phase) {
            // Waiting draws nothing that moves: it may wait a long while.
            ClonePhase.waiting => null,
            // Done draws a still spinner, as waiting draws nothing that
            // moves: the agent may take a while to start (#5664 review M11).
            ClonePhase.done => const SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(value: 0.75, strokeWidth: 2),
            ),
            ClonePhase.receiving || ClonePhase.resolving
                when supportsCancel && progress?.percent != null =>
              _bar(progress!.percent! / 100),
            _ => _bar(null),
          };
    final cloning = failure == null && phase != ClonePhase.done;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 320),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                failure ?? cloneHeadline(progress, repository, engineLabel),
                textAlign: TextAlign.center,
                style: grid.AppType.body(color: AppColors.text),
              ),
              if (motion != null) ...[const SizedBox(height: 12), motion],
              if (detail != null) ...[
                const SizedBox(height: 8),
                Text(
                  detail,
                  textAlign: TextAlign.center,
                  style: grid.AppType.caption(
                    color: AppColors.mutedStrong,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ],
              if (cloning && supportsCancel) ...[
                const SizedBox(height: 12),
                TextButton(
                  key: const Key('clone-pane-cancel'),
                  onPressed: onCancel,
                  child: const Text('Cancel'),
                ),
              ],
              if (failure != null) ...[
                const SizedBox(height: 16),
                Wrap(
                  alignment: WrapAlignment.center,
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    TextButton(
                      key: const Key('clone-pane-choose-folder'),
                      onPressed: onChooseFolder,
                      child: const Text('Choose folder'),
                    ),
                    FilledButton(
                      key: const Key('clone-pane-retry'),
                      onPressed: onRetry,
                      child: const Text('Retry'),
                    ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _bar(double? value) => ClipRRect(
    borderRadius: BorderRadius.circular(2),
    child: LinearProgressIndicator(
      value: value,
      minHeight: 4,
      backgroundColor: AppColors.border,
      color: AppColors.accent,
    ),
  );
}
