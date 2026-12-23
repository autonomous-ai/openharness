/// `Switch accounts automatically`, at the top of Settings ▸ Accounts (#5661): the account's `switch_accounts`
/// experiment, one choice for all its computers. It sits here, by the order it follows, and not in Settings ▸
/// Experimental.
library;

import 'dart:async';

import 'package:flutter/material.dart';

import '../../../shared/theme/app_icons.dart';
import '../../../shared/theme/app_theme.dart';
import '../../../shared/widgets/setting_row.dart';
import '../../experimental_features.dart';

const kBeta = 'Beta';
const kSwitchWarning =
    'The labs may treat this as avoiding their limits and lock the account.';

/// What a switch does to an agent's background commands (#5926). The phone's
/// `account_lines.dart` has the same words.
const kSwitchRestarts =
    'A switch restarts the agent: its background commands stop, and it is told to start them again.';
const kRefresh = 'Refresh';

class SwitchAccountsToggle extends StatelessWidget {
  const SwitchAccountsToggle({super.key, required this.store});

  final ExperimentalFeaturesStore store;

  static const feature = ExperimentalFeature.switchAccounts;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: store,
    builder: (context, _) {
      AppTheme.watch(context);
      // Nothing until the account says, and nothing from a backend without it, but where it is on there, so that it
      // can be turned off.
      if (!store.loaded ||
          !(store.isAvailable(feature) || store.enabled(feature))) {
        return const SizedBox.shrink();
      }
      final saving = store.savingFeature == feature;
      final error = store.errorFeature == feature ? store.error : null;
      final small = Theme.of(context).textTheme.bodySmall;
      return Padding(
        padding: const EdgeInsets.only(bottom: AppDesktop.groupGap),
        child: SettingRow(
          key: const ValueKey('switch-accounts'),
          title: feature.label,
          badge: kBeta,
          detail: feature.description,
          inlineControl: true,
          controlSemanticLabel: feature.label,
          control: Switch(
            // What was asked shows at once; a refused write turns it back.
            value: saving ? !store.enabled(feature) : store.enabled(feature),
            onChanged: store.saving
                ? null
                : (on) => unawaited(store.set(feature, on)),
          ),
          footer: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(bottom: AppDesktop.controlGap),
                // A second line of the row's detail, in its style.
                child: Text(kSwitchRestarts, style: small),
              ),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 1, right: 6),
                    child: Icon(
                      AppIcons.triangleAlert,
                      size: AppIcons.inlineSize,
                      color: AppPalette.warn,
                    ),
                  ),
                  Expanded(
                    child: Text(
                      kSwitchWarning,
                      style: small?.copyWith(color: AppPalette.warn),
                    ),
                  ),
                ],
              ),
              if (error != null)
                Wrap(
                  spacing: AppDesktop.controlGap,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Semantics(
                      liveRegion: true,
                      child: Text(
                        error,
                        style: small?.copyWith(
                          color: Theme.of(context).colorScheme.error,
                        ),
                      ),
                    ),
                    TextButton(
                      onPressed: () => unawaited(store.refresh()),
                      child: const Text(kRefresh),
                    ),
                  ],
                ),
            ],
          ),
        ),
      );
    },
  );
}
