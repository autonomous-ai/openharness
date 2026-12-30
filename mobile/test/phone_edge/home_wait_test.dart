import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/measurement/product_measurement.dart';
import 'package:harness_mobile/phone/agent_home.dart';
import 'package:harness_mobile/phone/machines_tab.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart' show LinkAsk;

import 'edge_fixture.dart';

/// A launch wait that goes on: the computers are offered, and opening them that way is counted.
void main() {
  testWidgets(
    'a long wait offers the computers, counted as opened by a button',
    (tester) async {
      setPhone(tester, largePhone);
      final usage = RecordedOpenings();
      // The computer is up but its sessions never arrive: home waits on them.
      final app = edgeApp(
        agents: const [],
        load: AgentLoadStatus.loading,
        productMeasurement: usage,
      );
      addTearDown(app.dispose);
      await tester.pumpWidget(
        phoneApp(
          PhoneShellScope(
            onMachineLinked: (_) {},
            onOpenAgent: (_, _) {},
            child: AgentHome(notifier: app),
          ),
        ),
      );
      await frames(tester);
      expect(find.byKey(const ValueKey('home-wait-computers')), findsNothing);

      await tester.pump(const Duration(seconds: 16));
      await frames(tester);
      await tapInView(
        tester,
        find.byKey(const ValueKey('home-wait-computers')),
      );
      await frames(tester, count: 6);

      expect(find.byType(MachinesTab), findsOneWidget);
      expect(usage.opened, [(PhoneScreen.computers, ScreenOpening.button)]);
      await unmount(tester);
    },
  );

  testWidgets(
    'while the device list is read, a removed computer is an answer, a locked one is not',
    (tester) async {
      setPhone(tester, largePhone);
      for (final ask in [LinkAsk.removed, null]) {
        final app = _Settling();
        addTearDown(app.dispose);
        const machine = Machine(
          machineId: 'm',
          authMode: MachineAuthMode.remote,
          name: 'studio',
        );
        app.machines = [machine];
        app.machineStates['m'] = MachineState(machine)
          ..nodeOnline = ask == null
          ..needsLink = true
          ..linkAsk = ask;
        await tester.pumpWidget(
          phoneApp(
            PhoneShellScope(
              key: UniqueKey(),
              onMachineLinked: (_) {},
              onOpenAgent: (_, _) {},
              child: AgentHome(notifier: app),
            ),
          ),
        );
        await frames(tester);
        expect(
          find.byType(MachinesTab),
          ask == null ? findsNothing : findsOneWidget,
        );
        await unmount(tester);
      }
    },
  );
}

class _Settling extends AppNotifier {
  _Settling()
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
      );

  @override
  bool get deviceTrustSettling => true;
}
