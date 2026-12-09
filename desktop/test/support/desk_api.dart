import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/state/desk_sync.dart';

/// [ops] applied as the backend applies them (`backend/src/lib/desk.ts`): in
/// order, a `pane.add` to a tab that already holds [deskMaxPanes] panes
/// changes nothing (`DESK_MAX_PANES`), and a tab keeps of its layout only
/// what `layoutKept` keeps. Every fake desk in these tests applies ops so.
List<DeskTab> applyBackendDeskOps(
  List<DeskTab> tabs,
  List<Map<String, dynamic>> ops,
) {
  for (final op in ops) {
    if (op['op'] == 'pane.add' &&
        (tabs.where((t) => t.id == op['tabId']).firstOrNull?.panes.length ??
                0) >=
            deskMaxPanes) {
      continue;
    }
    tabs = [
      for (final t in applyDeskOps(tabs, [op]))
        t.layout == null ? t : t.copyWith(layout: _layoutKept(t.layout!)),
    ];
  }
  return tabs;
}

/// The backend's `layoutKept`: presets and arrangements for up to
/// [deskMaxPanes] panes, then the last 16 arrangements (`DESK_MAX_SIZES`).
DeskLayout _layoutKept(DeskLayout layout) {
  final sizes = [
    for (final e in layout.sizes.entries)
      if (e.value.length <= deskMaxPanes) e,
  ];
  return DeskLayout(
    presets: {
      for (final e in layout.presets.entries)
        if (int.tryParse(e.key) case final count? when count <= deskMaxPanes)
          e.key: e.value,
    },
    sizes: Map.fromEntries(
      sizes.skip(sizes.length > 16 ? sizes.length - 16 : 0),
    ),
  );
}

/// The desk as the backend keeps it ([applyBackendDeskOps]).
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
    doc = DeskDoc(
      revision: doc.revision + 1,
      tabs: applyBackendDeskOps(doc.tabs, ops),
    );
    return _json();
  }

  /// Agent Messages is asked about once the desk is; this desk has none.
  @override
  Future<Map<String, dynamic>?> readAgentMessageTabs() async => null;
}
