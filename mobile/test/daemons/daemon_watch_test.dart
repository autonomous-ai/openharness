// What the daemon watches on a phone, read off the app: open questions (the
// machine's, or a dialog read off the screen), turns under way, and harnesses
// that failed to start. An offline machine is not a failure.
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/daemon_scope.dart';
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/state/terminal_pane.dart';

import '../agent_pager_fixture.dart';
import '../support/cli_dialog_lines.dart';

void main() {
  test('the daemon watches questions, turns and failed starts', () {
    final app = pagerApp(PagerConn());
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!;
    final first = machine.agents.first.id;
    final second = machine.agents[1].id;

    var seen = observeDaemon(app);
    expect(seen.watch.needs, isEmpty);
    expect(seen.watch.working, isEmpty);
    expect(seen.facts.harnesses, machine.agents.length);

    machine.processingAgentIds.add(first);
    machine.blockedAgents[second] = PendingQuestion(
      machineId: 'm',
      agentId: second,
      requestId: 'q1',
      answerKey: 'k',
      prompt: 'Run the migration?',
      options: const ['yes', 'no'],
      multi: false,
      since: DateTime(2026),
    );
    seen = observeDaemon(app);
    expect(seen.watch.working, {'m/$first'});
    expect(seen.watch.needs, {'m/$second#q1'});
    expect(seen.facts.waiting.single.q, 'Run the migration?');

    // A dialog read off the screen counts, unless the machine said so already.
    seen = observeDaemon(
      app,
      onScreen: {
        'm/$second#pane:x': (who: 'b', q: 'again?'),
        'm/$first#pane:y': (who: 'a', q: 'Proceed?'),
      },
    );
    expect(seen.watch.needs, {'m/$second#q1', 'm/$first#pane:y'});
    expect(seen.facts.waiting, hasLength(2));

    // An offline machine is not a failure: the face stays as it was.
    machine.nodeOnline = false;
    seen = observeDaemon(app);
    expect(seen.watch.failing, isEmpty);
  });

  // A dialog is the engine's own screen: the face says the line its daemon
  // sent, as it says a question's words (#5694).
  for (final MapEntry(key: kind, value: line) in cliDialogLines().entries) {
    test('the daemon counts a $kind dialog as waiting, by its line', () {
      final app = pagerApp(PagerConn());
      addTearDown(app.dispose);
      final machine = app.stateOf('m')!;
      final second = machine.agents[1].id;
      PendingQuestion dialog({String? line}) => PendingQuestion.fromPayload(
        machineId: 'm',
        agentId: second,
        payload: {
          'requestId': 'd_$kind',
          'questions': <Object>[],
          'dialog': kind,
          'line': ?line,
        },
        now: DateTime(2026),
      )!;

      machine.blockedAgents[second] = dialog(line: line);
      var seen = observeDaemon(app);
      expect(seen.watch.needs, {'m/$second#d_$kind'});
      expect(seen.facts.waiting.single.q, line);

      // A daemon from before #5694 sends no line.
      machine.blockedAgents[second] = dialog();
      seen = observeDaemon(app);
      expect(seen.facts.waiting.single.q, 'Needs you');
    });
  }

  // Its row says background (#6127): the daemon does not call it working.
  test('a turn that only waits for its commands is not work', () {
    final app = pagerApp(PagerConn());
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!;
    final [waits, runsAlong, ...rest] = machine.agents;
    Agent counted(Agent agent, AgentBackground background) => Agent(
      id: agent.id,
      name: agent.name,
      engine: 'claude',
      background: background,
    );
    machine
      ..agentsListedAt = DateTime(2026)
      ..agents = [
        counted(waits, const AgentBackground(1, waits: true)),
        counted(runsAlong, const AgentBackground(1)),
        ...rest,
      ]
      ..processingAgentIds.addAll([waits.id, runsAlong.id]);

    final seen = observeDaemon(app);
    expect(seen.watch.working, {'m/${runsAlong.id}'});
    expect(seen.facts.working, [runsAlong.name]);
  });

  test('a harness open here that failed to start is a failure', () {
    final app = pagerApp(PagerConn());
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!;
    final agent = machine.agents.first;
    machine.agents = [
      Agent(
        id: agent.id,
        name: agent.name,
        engine: 'claude',
        launchState: 'failed',
      ),
      ...machine.agents.skip(1),
    ];
    app.activeSwarm.panes.add(
      TerminalPane(id: 901, machineId: 'm', agentId: agent.id),
    );
    final seen = observeDaemon(app);
    expect(seen.watch.failing, {'m/${agent.id}'});
    expect(seen.facts.failing, [agent.name]);
  });
}
