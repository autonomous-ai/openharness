import 'dart:async';

import 'package:harness/auth/cli_link.dart';

/// In-memory CLI for password UI/native fixtures. Never invokes a process or
/// reads a Harness home. Every password used with this fake is fixture text.
class PasswordCli implements CliLink {
  String? unlinkError;
  CliLinkListResult links = const CliLinkListResult();
  final unlinks = <String>[];
  int lists = 0;
  Completer<CliLinkListResult>? listReply;
  Completer<String?>? unlinkReply;
  Object? listFailure;

  @override
  Future<CliLinkListResult> list() async {
    lists++;
    if (listFailure case final error?) throw error;
    return listReply?.future ?? links;
  }

  @override
  Future<String?> unlink(String machineId) async {
    unlinks.add(machineId);
    final error = await (unlinkReply?.future ?? Future.value(unlinkError));
    if (error == null) {
      links = CliLinkListResult(
        machines: links.machines
            .where((machine) => machine.machineId != machineId)
            .toList(),
      );
    }
    return error;
  }

  @override
  Future<CliLinkConnectResult> connect(
    String machineId,
    String password, {
    void Function(String stage)? onProgress,
    String? displayName,
  }) async => const CliLinkConnectResult();
}
