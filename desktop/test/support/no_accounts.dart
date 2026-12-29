import 'package:harness/ws/ws_conn.dart';

/// What a Harness from before accounts answers `accounts_list`: a new agent there starts as it always has.
Never noAccounts() => throw const WsRequestFailure(
  responseType: 'accounts_list_result',
  code: 'UNSUPPORTED',
);
