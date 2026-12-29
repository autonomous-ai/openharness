import 'dart:async';

import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/state/desk_sync.dart';

/// [ops] applied as the backend applies them (`backend/src/lib/desk.ts`): in
/// order, a `pane.add` to a tab that already holds [deskMaxPanes] tiles
/// changes nothing (`DESK_MAX_PANES`), and a tab keeps of its layout only
/// what `layoutKept` keeps. Every fake desk in these tests applies ops so.
List<DeskTab> applyBackendDeskOps(
  List<DeskTab> tabs,
  List<Map<String, dynamic>> ops,
) {
  for (final op in ops) {
    final tab = tabs.where((t) => t.id == op['tabId']).firstOrNull;
    // A clone is one of the tab's tiles too (#5664).
    if (op['op'] == 'pane.add' &&
        (tab?.panes.length ?? 0) + (tab?.clones.length ?? 0) >= deskMaxPanes) {
      continue;
    }
    tabs = [
      for (final t in applyDeskOps(tabs, [op]))
        t.layout == null ? t : t.copyWith(layout: _layoutKept(t.layout!)),
    ];
  }
  return tabs;
}

/// The backend's `layoutKept`: presets for up to [deskMaxPanes] panes,
/// arrangements of up to [deskMaxArrangedTiles] tiles
/// (`DESK_MAX_ARRANGED_TILES`), then the last 16 arrangements
/// (`DESK_MAX_SIZES`).
DeskLayout _layoutKept(DeskLayout layout) {
  final sizes = [
    for (final e in layout.sizes.entries)
      if (e.value.length <= deskMaxArrangedTiles) e,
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

  /// Every batch a window sent, in order, whether it changed the desk or not,
  /// refused ones included.
  final batches = <List<Map<String, dynamic>>>[];

  /// The statuses the next writes are refused with, first first, as the
  /// backend or the daemon refuses a body for good (400, 413) or for now (409,
  /// 503): such a write is recorded and changes nothing.
  final refusals = <int>[];

  /// Thrown by every read and write while set: a connection that is not there.
  Object? failWith;

  /// How many times the desk was read.
  int reads = 0;

  /// While set, a write waits for it before it answers, so what a window does
  /// meanwhile queues behind the write that is out.
  Completer<void>? writeGate;

  /// While set, a read waits for it before it answers.
  Completer<void>? readGate;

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
  Future<Map<String, dynamic>?> desk() async {
    reads++;
    if (readGate case final gate?) await gate.future;
    if (failWith case final error?) throw error;
    return _json();
  }

  @override
  Future<Map<String, dynamic>?> deskOps(List<Map<String, dynamic>> ops) async {
    if (failWith case final error?) throw error;
    batches.add(ops);
    final refusal = refusals.isEmpty ? null : refusals.removeAt(0);
    if (writeGate case final gate?) await gate.future;
    if (refusal != null) throw ApiException('refused', status: refusal);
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
