import 'package:flutter/material.dart';

import '../../../accounts/account_lines.dart';
import '../../../shared/theme/app_icons.dart';
import '../../../shared/theme/app_theme.dart';

/// `Add account` of one engine on one computer, and why the last one was not added.
class AddAccount extends StatelessWidget {
  const AddAccount({
    super.key,
    required this.onSignIn,
    this.enabled = true,
    this.adding = false,
    this.error,
  });

  /// Adds a new account and signs in to it.
  final VoidCallback onSignIn;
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
        OutlinedButton(
          onPressed: enabled ? onSignIn : null,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            spacing: 6,
            children: [
              const Icon(AppIcons.plus, size: AppIcons.inlineSize),
              Flexible(child: Text(adding ? kAdding : kAddAccount)),
            ],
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
