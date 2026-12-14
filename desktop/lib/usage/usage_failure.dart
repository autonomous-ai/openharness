import 'usage_window.dart';

/// Turns a finished request into the state the rail should draw.
///
/// Shared because the two vendors fail in the same four ways even though they
/// succeed in different shapes.
ProviderUsage? usageFailureFor(UsageProvider provider, int? statusCode) {
  if (statusCode == null) {
    return ProviderUsage(
      provider: provider,
      status: UsageStatus.failed,
      message: 'Could not reach ${provider.label}',
    );
  }
  if (statusCode == 401 || statusCode == 403) {
    return ProviderUsage(
      provider: provider,
      status: UsageStatus.signedOut,
      message: 'Sign in to ${provider.label} to see usage',
    );
  }
  if (statusCode >= 400) {
    return ProviderUsage(
      provider: provider,
      status: UsageStatus.failed,
      message: '${provider.label} answered $statusCode',
    );
  }
  return null;
}

/// The state a provider is in when its CLI has never signed in here.
ProviderUsage signedOut(UsageProvider provider) => ProviderUsage(
  provider: provider,
  status: UsageStatus.signedOut,
  message: 'Sign in to ${provider.label} to see usage',
);
