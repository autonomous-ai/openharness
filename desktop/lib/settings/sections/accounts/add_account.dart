import 'package:flutter/material.dart';

import '../../../accounts/account_lines.dart';
import '../../../accounts/accounts_models.dart';
import '../../../shared/theme/app_icons.dart';
import '../../../shared/theme/app_theme.dart';
import '../../../shared/widgets/app_menu.dart';
import 'keyed_menu.dart';

/// `Add account` of one engine on one computer, and why the last one was not added.
class AddAccount extends StatelessWidget {
  const AddAccount({
    super.key,
    required this.offered,
    required this.onSignIn,
    required this.onFolder,
    this.onPickFolder,
    this.enabled = true,
    this.adding = false,
    this.error,
  });

  /// The folders found on that computer.
  final List<OfferedFolder> offered;

  /// Adds a new account and signs in to it.
  final VoidCallback onSignIn;
  final ValueChanged<OfferedFolder> onFolder;

  /// The system's folder panel. Null: that computer is another one, and it offers the folders it found alone.
  final VoidCallback? onPickFolder;
  final bool enabled;

  /// This engine's is the account that is being added.
  final bool adding;
  final String? error;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return Column(
      // The button stays where it is when an error comes.
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        KeyedMenu(
          width: 320,
          rows: (first) => [
            AppMenuItem(label: kSignIn, focusNode: first, onPressed: onSignIn),
            if (onPickFolder case final pick?)
              AppMenuItem(label: '$kUseFolder…', onPressed: pick),
            if (offered.isNotEmpty) ...[
              const AppMenuDivider(),
              if (onPickFolder == null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
                  child: Text(
                    kUseFolder,
                    style: AppType.caption(color: AppPalette.textSecondary),
                  ),
                ),
              for (final folder in offered)
                AppMenuItem(
                  key: ValueKey(folder.path),
                  label: folder.label,
                  detail: folder.path,
                  onPressed: () => onFolder(folder),
                ),
            ],
          ],
          button: (toggle) => OutlinedButton(
            onPressed: enabled ? toggle : null,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              spacing: 6,
              children: [
                const Icon(AppIcons.plus, size: AppIcons.inlineSize),
                Flexible(child: Text(adding ? kAdding : kAddAccount)),
                const Icon(AppIcons.chevronDown, size: 14),
              ],
            ),
          ),
        ),
        if (error case final error?) ...[
          const SizedBox(height: AppDesktop.controlGap),
          Semantics(
            liveRegion: true,
            child: Text(
              error,
              style: AppType.body(color: Theme.of(context).colorScheme.error),
            ),
          ),
        ],
      ],
    );
  }
}
