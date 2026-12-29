import 'cli_link.dart';

/// The machines this one trusts: `harness link list/unlink` through [CliLink], or the app's own pins
/// in a viewer build (`viewer/direct_link.dart`).
abstract interface class PeerLinkClient {
  Future<CliLinkListResult> list();

  /// Null on success.
  Future<String?> unlink(String machineId);
}
