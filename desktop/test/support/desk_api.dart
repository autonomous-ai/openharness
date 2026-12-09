import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/state/desk_sync.dart';

/// The desk as the backend keeps it (`backend/src/lib/desk.ts`): ops apply in
/// order, and a `pane.add` to a tab that already holds [deskMaxPanes] panes
/// changes nothing, as `DESK_MAX_PANES` does.
class DeskApi extends ApiClient {
  DeskApi() : super(config: AppConfig.dev, session: AuthSession());

  DeskDoc doc = const DeskDoc(revision: 0, tabs: []);

  /// Every batch a window sent, in order, whether it changed the desk or not.
  final batches = <List<Map<String, dynamic>>>[];

  DeskTab? tab(String id) => doc.tabs.where((t) => t.id == id).firstOrNull;

  /// The `pane.add` ops sent for [agentId], into [tabId] when given.
  List<Map<String, dynamic>> addsOf(String agentId, {String? tabId}) => [
    for (final op in batches.expand((batch) => batch))
      if (op['op'] == 'pane.add' &&
          op['agentId'] == agentId &&
          (tabId == null || op['tabId'] == tabId))
        op,
  ];

  Map<String, dynamic> _json() => {
    'revision': doc.revision,
    'tabs': [for (final t in doc.tabs) t.toJson()],
  };

  @override
  Future<Map<String, dynamic>?> desk() async => _json();

  @override
  Future<Map<String, dynamic>?> deskOps(List<Map<String, dynamic>> ops) async {
    batches.add(ops);
    var tabs = doc.tabs;
    for (final op in ops) {
      final full =
          op['op'] == 'pane.add' &&
          (tabs.where((t) => t.id == op['tabId']).firstOrNull?.panes.length ??
                  0) >=
              deskMaxPanes;
      if (!full) tabs = applyDeskOps(tabs, [op]);
    }
    doc = DeskDoc(revision: doc.revision + 1, tabs: tabs);
    return _json();
  }

  /// Agent Messages is asked about once the desk is; this desk has none.
  @override
  Future<Map<String, dynamic>?> readAgentMessageTabs() async => null;
}
