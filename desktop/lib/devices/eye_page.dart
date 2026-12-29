import 'package:flutter/material.dart';

import '../shared/theme/app_icons.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../state/dial_status.dart';
import '../widgets/desktop_chrome.dart';

/// The Harness Eye's card and page on the Devices tab (#5158). They only read `dial_status.eye`: the Eye's
/// state and who asked it to look or listen. No picture, sound or control: what it saw went to the agent
/// that asked, and only there.
abstract final class EyeCopy {
  static const name = 'Harness Eye';
  static const model = 'SenseCAP Watcher';
  static const connection = 'USB';

  static String lens(EyeLens lens) => switch (lens) {
    EyeLens.clear => 'Clear',
    EyeLens.covered => 'Covered',
    EyeLens.unknown => 'Not checked',
  };

  /// `Builder08 looked`, `Builder08 listened 5 s`.
  static String asked(EyeActivity entry) => switch (entry.kind) {
    EyeKind.look => '${entry.agent} looked',
    EyeKind.listen when entry.secs != null =>
      '${entry.agent} listened ${entry.secs} s',
    EyeKind.listen => '${entry.agent} listened',
  };

  /// Words for the devices process's outcome keys; null for a key this window does not know.
  static String? outcome(String key) => switch (key) {
    'sent' => 'Sent',
    'cancelled' => 'Cancelled',
    'busy' => 'Busy',
    'timeout' => 'No turn',
    'fail-dark' => 'Too dark',
    'fail-empty' => 'Nothing in view',
    'fail-blurry' => 'Blurry',
    'fail-covered' => 'Lens covered',
    'fail-off' => 'Eye off',
    'fail-frame' => 'No frame',
    'unplugged' => 'Unplugged',
    _ => null,
  };

  static String clock(DateTime at) {
    final local = at.toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${two(local.hour)}:${two(local.minute)}:${two(local.second)}';
  }
}

/// The Eye's card beside the dials' cards, the same frame as `DeviceCard`; public for the elements gallery.
class EyeCard extends StatelessWidget {
  const EyeCard({
    super.key,
    required this.machineName,
    required this.selected,
    required this.onPressed,
  });
  final String machineName;
  final bool selected;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => Semantics(
    selected: selected,
    button: true,
    label:
        '${EyeCopy.name}, ${EyeCopy.model}, $machineName, ${EyeCopy.connection}',
    child: Material(
      color: selected ? DesktopChrome.selection : DesktopChrome.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: BorderSide(
          color: selected ? DesktopChrome.accent : DesktopChrome.rim,
          width: selected ? 1.5 : 1,
        ),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        key: const ValueKey('device-card-eye'),
        onTap: onPressed,
        child: ExcludeSemantics(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // No photograph of the Watcher ships with the app: its mark stands in.
              SizedBox(
                height: 116,
                child: ColoredBox(
                  color: DesktopChrome.field,
                  child: Center(
                    child: Icon(
                      AppIcons.eye,
                      size: 40,
                      color: DesktopChrome.muted,
                    ),
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(15, 13, 15, 14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            EyeCopy.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: DesktopChrome.text(medium: true),
                          ),
                        ),
                        if (selected) ...[
                          const SizedBox(width: 5),
                          Icon(
                            AppIcons.circleCheck,
                            size: 16,
                            color: DesktopChrome.accent,
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(EyeCopy.model, style: DesktopChrome.metadata()),
                    const SizedBox(height: 3),
                    Text(
                      machineName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DesktopChrome.metadata(),
                    ),
                    const SizedBox(height: 9),
                    Text(
                      EyeCopy.connection,
                      style: DesktopChrome.metadata(
                        color: DesktopChrome.foreground,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

/// The Eye's page below the cards: State, then Activity newest first. With no Activity there is no
/// Activity section. Public for the elements gallery.
class EyePage extends StatelessWidget {
  const EyePage({super.key, required this.eye});
  final HarnessEye eye;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return Column(
      key: const ValueKey('eye-page'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _EyePanel(
          title: 'State',
          children: [
            _EyeFact('Lens', EyeCopy.lens(eye.lens)),
            _EyeFact('Aimed', eye.aimed ? 'Yes' : 'No'),
            _EyeFact('Eye', eye.on ? 'On' : 'Off'),
          ],
        ),
        if (eye.activity.isNotEmpty) ...[
          const SizedBox(height: 16),
          _EyePanel(
            title: 'Activity',
            children: [
              for (final entry in eye.activity.reversed) _EyeActivityRow(entry),
            ],
          ),
        ],
      ],
    );
  }
}

class _EyePanel extends StatelessWidget {
  const _EyePanel({required this.title, required this.children});
  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
    decoration: BoxDecoration(
      color: grid.AppGlass.surfaceFill,
      borderRadius: BorderRadius.circular(14),
      boxShadow: grid.AppGlass.cardShadow,
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(title, style: DesktopChrome.heading()),
        const SizedBox(height: 6),
        ...children,
      ],
    ),
  );
}

class _EyeFact extends StatelessWidget {
  const _EyeFact(this.label, this.value);
  final String label, value;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 6),
    child: Row(
      children: [
        Expanded(child: Text(label, style: DesktopChrome.text())),
        Text(value, style: DesktopChrome.text(medium: true)),
      ],
    ),
  );
}

class _EyeActivityRow extends StatelessWidget {
  const _EyeActivityRow(this.entry);
  final EyeActivity entry;

  @override
  Widget build(BuildContext context) {
    final outcome = EyeCopy.outcome(entry.outcome);
    return Padding(
      key: const ValueKey('eye-activity-row'),
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        children: [
          SizedBox(
            width: 72,
            child: Text(
              EyeCopy.clock(entry.at),
              style: DesktopChrome.metadata().copyWith(
                fontFeatures: grid.AppFont.tabularFigures,
              ),
            ),
          ),
          Expanded(
            child: Text(
              EyeCopy.asked(entry),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: DesktopChrome.text(),
            ),
          ),
          const SizedBox(width: 12),
          Text(entry.lab, style: DesktopChrome.metadata()),
          const SizedBox(width: 16),
          // A key from a newer devices process has no words here yet: its slot stays, empty.
          SizedBox(
            width: 112,
            child: outcome == null
                ? null
                : Text(
                    outcome,
                    textAlign: TextAlign.end,
                    style: DesktopChrome.control(),
                  ),
          ),
        ],
      ),
    );
  }
}
