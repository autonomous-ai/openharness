import 'cli_link.dart';

/// This phone's links to machines, as the app itself makes and drops them (`viewer/direct_link.dart`).
abstract interface class PeerLinkClient {
  /// Pairing by the one-time code a desktop app's "Add phone" QR carries (`viewer/code_link.dart`).
  /// [label] is how the machine lists this device; [displayName] is how an error names the machine.
  Future<CliLinkConnectResult> connectWithCode(
    String machineId,
    String code, {
    required String label,
    String? displayName,
  });

  Future<CliLinkListResult> list();

  /// Null on success.
  Future<String?> unlink(String machineId);
}
